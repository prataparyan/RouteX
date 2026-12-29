import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  dispatch,
  neighbourhoods,
  rejection,
  roster,
  type DispatchPool,
  type VehicleEntry,
} from './fleet.ts';
import { runStatus } from './src/incidents.ts';
import { complete, remainingLoad } from './src/manifest.ts';
import {
  available,
  signature,
  type DispatchSummary,
  type MatchStatus,
  type PoolView,
  type Ticket,
} from './src/matching.ts';

export interface OfferOptions {
  now?: () => number;
  durationMs?: number;
  missLimit?: number;
  warningSeconds?: number;
}
type Pending = Ticket & { pool: string; rider: string; ids: number[] };
type Reason = 'accepted' | 'rejected' | 'expired' | 'withdrawn';

// Store distinct wake-up times. A single timer drains all offers due together.
// Cancelled deadlines are removed lazily and cannot expire a replacement offer.
class Deadlines {
  private values: number[] = [];
  push(n: number) {
    let i = this.values.length;
    while (i) {
      const parent = (i - 1) >> 1;
      if (this.values[parent] <= n) break;
      this.values[i] = this.values[parent];
      i = parent;
    }
    this.values[i] = n;
  }
  pop() {
    const last = this.values.pop();
    if (last === undefined || !this.values.length) return;
    let i = 0;
    while (i * 2 + 1 < this.values.length) {
      let child = i * 2 + 1;
      if (this.values[child + 1] < this.values[child]) child++;
      if (last <= this.values[child]) break;
      this.values[i] = this.values[child];
      i = child;
    }
    this.values[i] = last;
  }
  get length() {
    return this.values.length;
  }
  get first() {
    return this.values[0] ?? Infinity;
  }
}

export function offerDesk(
  db: DatabaseSync,
  read: () => DispatchPool | undefined,
  opts: OfferOptions = {},
) {
  const now = opts.now ?? Date.now;
  const duration = opts.durationMs ?? 45000,
    missLimit = opts.missLimit ?? 2,
    warningSeconds = opts.warningSeconds ?? 10;
  const fleet = roster(db, now);
  db.exec(`CREATE TABLE IF NOT EXISTS delivery_offers(
    offer_id TEXT PRIMARY KEY, pool_id TEXT NOT NULL, rider_id TEXT NOT NULL,
    batch_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    status TEXT NOT NULL, closed_at INTEGER);
    CREATE UNIQUE INDEX IF NOT EXISTS pending_rider ON delivery_offers(rider_id) WHERE status='pending';
    CREATE UNIQUE INDEX IF NOT EXISTS pending_batch ON delivery_offers(pool_id,batch_id) WHERE status='pending';`);
  const current = db.prepare("SELECT * FROM delivery_offers WHERE status='pending'");
  const insert = db.prepare("INSERT INTO delivery_offers VALUES(?,?,?,?,?,?,'pending',NULL)");
  const end = db.prepare(
    "UPDATE delivery_offers SET status=?,closed_at=? WHERE offer_id=? AND status='pending' AND (? OR expires_at>?)",
  );
  const readPending = (): Pending[] =>
    current.all().map((o) => ({
      rider: String(o.rider_id),
      pool: String(o.pool_id),
      ids: String(o.batch_id).split(',').map(Number),
      createdAt: Number(o.created_at),
      expiresAt: Number(o.expires_at),
      offerId: String(o.offer_id),
    }));
  function close(id: string, reason: Reason) {
    const time = now();
    const automatic = reason === 'expired' || reason === 'withdrawn';
    if (!end.run(reason, time, id, automatic ? 1 : 0, time).changes)
      throw Object.assign(Error('This offer has changed.'), { status: 409 });
  }
  function respond(
    r: VehicleEntry,
    state: DispatchPool,
    ticket: Ticket,
    ids: number[],
    reason: Exclude<Reason, 'withdrawn'>,
  ) {
    close(ticket.offerId, reason);
    if (reason !== 'accepted') r.declined.push(rejection(state.pool, ids));
    r.misses = reason === 'expired' ? (r.misses ?? 0) + 1 : 0;
    r.inactive = r.misses >= missLimit;
    r.since = now();
    fleet.save(r);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wake = Infinity;
  let heap = new Deadlines();
  let scheduled = new Set<number>();
  function schedule(entries: VehicleEntry[], matches: Map<string, MatchStatus>) {
    const needed = new Set<number>();
    for (const m of matches.values()) if (m.ticket) needed.add(m.ticket.expiresAt);
    for (const r of entries) if (r.expires) needed.add(r.expires);
    if (heap.length > 2 * needed.size + 32) {
      heap = new Deadlines();
      scheduled = new Set();
    }
    for (const time of needed)
      if (!scheduled.has(time)) {
        heap.push(time);
        scheduled.add(time);
      }
    while (heap.length && !needed.has(heap.first)) {
      scheduled.delete(heap.first);
      heap.pop();
    }
    if (timer && wake === heap.first) return;
    clearTimeout(timer);
    wake = heap.first;
    if (opts.now || !Number.isFinite(wake)) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        if (db.isOpen === false) return;
        try {
          sync();
        } catch (error) {
          console.error('Dispatch refresh failed', error);
          wake = 0;
        }
      },
      Math.max(1, wake - now()),
    );
    timer.unref();
  }
  // The caller owns BEGIN IMMEDIATE. Never yield between reading the active
  // tickets, withdrawing invalid matches and inserting replacements.
  function reconcile(s: DispatchPool) {
    const time = now();
    fleet.cleanup();
    const entries = fleet.online();
    const byId = new Map(entries.map((e) => [e.id, e]));
    const live = new Map<string, Pending>();
    for (const p of readPending()) {
      const rider = byId.get(p.rider);
      if (!rider || rider.inactive || p.pool !== s.pool.id) close(p.offerId, 'withdrawn');
      else if (time >= p.expiresAt) respond(rider, s, p, p.ids, 'expired');
      else live.set(p.rider, p);
    }
    const matches = dispatch(
      s,
      entries,
      new Map([...live].map(([id, p]) => [id, signature(p.ids)])),
    );
    for (const [id, p] of live) {
      const m = matches.get(id);
      if (m?.offer && signature(m.offer.ids) === signature(p.ids)) {
        m.ticket = { offerId: p.offerId, createdAt: p.createdAt, expiresAt: p.expiresAt };
      } else close(p.offerId, 'withdrawn');
    }
    for (const [id, m] of matches) {
      if (!m.offer || m.ticket) continue;
      const ticket = { offerId: randomUUID(), createdAt: time, expiresAt: time + duration };
      insert.run(ticket.offerId, s.pool.id, id, signature(m.offer.ids), time, ticket.expiresAt);
      m.ticket = ticket;
    }
    return { entries, matches };
  }
  // A separate RouteX process can also use the same SQLite file.
  const dataVersion = db.prepare('PRAGMA data_version');
  let version = dataVersion.get()!.data_version;
  type Snapshot = ReturnType<typeof reconcile>;
  let latest: Snapshot = { entries: [], matches: new Map() };
  function commit(snapshot: Snapshot) {
    version = dataVersion.get()!.data_version;
    db.exec('COMMIT');
    latest = snapshot;
    schedule(snapshot.entries, snapshot.matches);
  }
  function sync() {
    db.exec('BEGIN IMMEDIATE');
    try {
      const s = read();
      commit(s ? reconcile(s) : { entries: [], matches: new Map() });
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  function snapshot() {
    if (now() >= wake || dataVersion.get()!.data_version !== version) sync();
    return latest;
  }
  function validate(s: DispatchPool, key: string, offerId: unknown) {
    const { entries, matches } = reconcile(s);
    const rider = entries.find((v) => v.id === key),
      match = matches.get(key);
    const ticket = match?.ticket,
      offer = match?.offer;
    if (
      !rider ||
      !match ||
      !ticket ||
      !offer ||
      offerId !== ticket.offerId ||
      ticket.expiresAt <= now()
    )
      throw Object.assign(Error('Offer expired or reassigned. Review your latest match.'), {
        status: 409,
      });
    return { rider, match, ticket, offer };
  }
  function info(
    s: DispatchPool,
    key?: string,
  ): Pick<PoolView, 'dispatch' | 'serverNow' | 'ready' | 'inactive' | 'match'> {
    const { entries, matches } = snapshot();
    const jobs = s.pool.batches.filter((b) => !complete(b));
    const claimed = new Set<number>();
    const rows: DispatchSummary['riders'] = [];
    for (const e of entries) {
      const m = matches.get(e.id),
        offer = m?.offer;
      if (!m && !e.inactive) continue;
      offer?.ids.forEach((id) => claimed.add(id));
      rows.push({
        name: e.rider ?? 'Rider',
        vehicle: e.name,
        capacity: e.capacity,
        online: true,
        status: e.inactive ? 'Inactive' : offer ? 'Offered' : 'Available',
        weight: offer?.weight,
        count: offer?.ids.length,
        expiresAt: m?.ticket?.expiresAt,
      });
    }
    for (const j of jobs) {
      const vehicle = j.trip.vehicle!;
      rows.push({
        name: j.partner,
        vehicle: vehicle.name,
        capacity: vehicle.availableKg!,
        online: entries.some((e) => e.id === s.owners[j.id]),
        status: runStatus(j),
        weight: remainingLoad(j),
        count: j.ids.length - j.confirmed.length,
      });
    }
    const unmatched = neighbourhoods(
      s.pool,
      available(s.pool).filter((id) => !claimed.has(id)),
    ).map((g) => ({
      area: s.pool.trip.stops[g.ids[0]].name,
      count: g.ids.length,
      weight: g.weight,
    }));
    return {
      serverNow: now(),
      ready: matches.size,
      match: key ? matches.get(key) : undefined,
      inactive: !!entries.find((e) => e.id === key)?.inactive,
      dispatch: { riders: rows, unmatched, warningSeconds, missLimit },
    };
  }
  sync();
  return { now, fleet, respond, validate, reconcile, commit, info, snapshot };
}
