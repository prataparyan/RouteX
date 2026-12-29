import type { DatabaseSync } from 'node:sqlite';
import { meters } from './shared.ts';
import {
  available,
  signature,
  suggestions,
  type Offer,
  type Pool,
  type MatchStatus,
} from './src/matching.ts';
import { complete, roundKg } from './src/manifest.ts';

export interface DispatchPool {
  pool: Pool;
  owners: Record<string, string>;
  excluded?: Record<string, number[]>;
  arrivals?: Record<string, number>;
}
export interface VehicleEntry {
  id: string;
  name: string;
  capacity: number;
  declined: string[];
  rider?: string;
  speed?: number;
  since?: number;
  misses?: number;
  inactive?: boolean;
  expires?: number;
}

export const expiresAfter = 90_000;
export function roster(db: DatabaseSync, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS rider_availability (
    id TEXT PRIMARY KEY, vehicle TEXT NOT NULL, capacity REAL NOT NULL,
    expires INTEGER NOT NULL, declined TEXT NOT NULL)`);
  // An older pool has no dispatch metadata. Keep its sessions and reservations.
  if (
    !db
      .prepare('PRAGMA table_info(rider_availability)')
      .all()
      .some((c) => c.name === 'dispatch')
  )
    db.exec("ALTER TABLE rider_availability ADD COLUMN dispatch TEXT NOT NULL DEFAULT '{}'");
  const upsert = db.prepare(`INSERT INTO rider_availability
    (id,vehicle,capacity,expires,declined,dispatch) VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET vehicle=excluded.vehicle,capacity=excluded.capacity,
    expires=excluded.expires,declined=excluded.declined,dispatch=excluded.dispatch`);
  const remove = db.prepare('DELETE FROM rider_availability WHERE id=?');
  const renew = db.prepare('UPDATE rider_availability SET expires=? WHERE id=? AND expires>?');
  const active = db.prepare('SELECT * FROM rider_availability WHERE expires>? ORDER BY rowid');
  const cleanup = db.prepare('DELETE FROM rider_availability WHERE expires<=?');
  function save(entry: VehicleEntry) {
    const { id, name, capacity, declined, expires, ...meta } = entry;
    upsert.run(
      id,
      name,
      capacity,
      expires ?? now() + expiresAfter,
      JSON.stringify(declined),
      JSON.stringify({ since: now(), ...meta }),
    );
  }
  function online(): VehicleEntry[] {
    return active
      .all(now())
      .map((r) => ({
        ...JSON.parse(String(r.dispatch)),
        id: String(r.id),
        name: String(r.vehicle),
        capacity: Number(r.capacity),
        expires: Number(r.expires),
        declined: JSON.parse(String(r.declined)),
      }));
  }
  return {
    save,
    online,
    cleanup: () => cleanup.run(now()),
    offline: (id: string) => remove.run(id),
    pulse: (id: string) => {
      const time = now();
      return !!renew.run(time + expiresAfter, id, time).changes;
    },
  };
}

export function neighbourhoods(pool: Pool, remaining = available(pool)) {
  const result: Offer[] = [];
  let left = remaining;
  while (left.length) {
    const total = roundKg(left.reduce((sum, id) => sum + pool.trip.stops[id].weight_kg!, 0));
    const group = suggestions(pool, total, left)[0];
    result.push(group);
    const members = new Set(group.ids);
    left = left.filter((id) => !members.has(id));
  }
  return result;
}

export function rejection(pool: Pool, ids: number[]) {
  return pool.id + '/' + signature(ids);
}

// Unit-capacity min-cost maximum flow. Reverse edges let a constrained rider
// displace a flexible one when that opens another complete assignment.
interface Arc {
  to: number;
  cost: bigint;
  reverse: number;
  open: boolean;
}
export function maximumMatching(costs: (bigint | null)[][]) {
  const nr = costs.length,
    nb = costs[0]?.length ?? 0;
  const source = nr + nb,
    sink = source + 1;
  const graph: Arc[][] = Array.from({ length: sink + 1 }, () => []);
  function add(a: number, b: number, cost: bigint) {
    const forward = { to: b, cost, open: true, reverse: graph[b].length };
    graph[b].push({ to: a, cost: -cost, open: false, reverse: graph[a].length });
    graph[a].push(forward);
  }
  costs.forEach((row, i) => {
    add(source, i, 0n);
    row.forEach((cost, j) => {
      if (cost !== null) add(i, nr + j, cost);
    });
  });
  for (let j = 0; j < nb; j++) add(nr + j, sink, 0n);
  for (;;) {
    // Queue-based Bellman-Ford handles negative reverse costs exactly.
    const distance: (bigint | undefined)[] = [],
      parent: number[] = [],
      path: Arc[] = [];
    const queue = [source],
      queued = new Set(queue);
    distance[source] = 0n;
    for (let k = 0; k < queue.length; k++) {
      const u = queue[k];
      queued.delete(u);
      for (const e of graph[u]) {
        if (!e.open) continue;
        const v = e.to,
          next = distance[u]! + e.cost;
        if (distance[v] !== undefined && distance[v]! <= next) continue;
        distance[v] = next;
        parent[v] = u;
        path[v] = e;
        if (!queued.has(v)) {
          queue.push(v);
          queued.add(v);
        }
      }
    }
    if (!path[sink]) break;
    for (let v = sink; v !== source; v = parent[v]) {
      path[v].open = false;
      graph[v][path[v].reverse].open = true;
    }
  }
  return costs.map(
    (_, i) => (graph[i].find((e) => e.to >= nr && e.to < source && !e.open)?.to ?? nr - 1) - nr,
  );
}

// Only used for breaking ties. Accepted trips still use directed road routes.
function estimate(pool: Pool, b: Offer) {
  const ids = [0, ...b.ids, ...(pool.trip.loop ? [0] : [])];
  const points = ids.map((i) => pool.trip.stops[i]);
  return points
    .slice(1)
    .reduce((d, p, i) => d + meters([p.lat, p.lng], [points[i].lat, points[i].lng]), 0);
}

export function dispatch(
  state: DispatchPool,
  entries: VehicleEntry[],
  pending = new Map<string, string>(),
) {
  const { pool, owners, excluded } = state;
  const busy = new Set(pool.batches.filter((b) => !complete(b)).map((b) => owners[b.id]));
  const riders = entries
    .filter((v) => !busy.has(v.id) && !v.inactive)
    .sort((a, b) => (a.since ?? 0) - (b.since ?? 0));
  const groups = neighbourhoods(pool);
  const ages = groups.map((b) => Math.min(...b.ids.map((id) => state.arrivals?.[id] ?? 0)));
  const dates = [...new Set(ages)].sort((a, b) => a - b);
  const routes = groups.map((b) => estimate(pool, b));
  const allowed = (r: VehicleEntry, i: number) => !excluded?.[r.id]?.includes(i);
  const passed = (r: VehicleEntry, b: Offer) => r.declined.includes(rejection(pool, b.ids));
  // Each radix exceeds every possible sum in the following column (50 batches).
  const costs = riders.map((r, i) =>
    groups.map((b, j) => {
      if (b.weight > r.capacity || passed(r, b) || !b.ids.every((k) => allowed(r, k))) return null;
      const change = pending.get(r.id) === signature(b.ids) ? 0n : 1n;
      const age = BigInt(dates.indexOf(ages[j]));
      const waste = BigInt(Math.round(10000 * (1 - b.weight / r.capacity)));
      const seconds = Math.min(
        1e8,
        Math.round((routes[j] * 3.6) / (r.speed ?? 22) + b.ids.length * pool.trip.service * 60),
      );
      return (
        (((change * 2501n + age) * 500001n + waste) * BigInt(50 * riders.length + 1) + BigInt(i)) *
          5000000001n +
        BigInt(seconds)
      );
    }),
  );
  const matched = maximumMatching(costs);
  const protectedBy = groups.map((_, j) => {
    const picked = matched.indexOf(j);
    return riders[picked >= 0 ? picked : costs.findIndex((row) => row[j] !== null)];
  });
  const offers = new Map<string, MatchStatus>();
  const split = new Map<string, number[]>();
  riders.forEach((r, i) => {
    const offer = groups[matched[i]];
    const status: MatchStatus = {
      ids: offer?.ids ?? [],
      single: !!offer,
      offer,
      held: [],
      canReview: false,
      missed: r.misses ?? 0,
    };
    const ids: number[] = [];
    groups.forEach((g, j) => {
      const eligible = g.ids.filter((k) => allowed(r, k));
      if (!eligible.length) return;
      if (passed(r, g)) {
        status.canReview = true;
        return;
      }
      const owner = protectedBy[j];
      if (!owner) ids.push(...eligible);
      else if (owner.id !== r.id) {
        if (costs[i][j] !== null) status.standby = true;
        else
          status.held.push({
            vehicle: owner.name,
            weight: g.weight,
            capacity: owner.capacity,
            ids: g.ids,
          });
      }
    });
    offers.set(r.id, status);
    if (!offer)
      split.set(
        r.id,
        ids.sort((a, b) => a - b),
      );
  });
  // After all intact offers are accounted for, build disjoint smaller loads.
  // Keep a live split ahead of new arrivals. A new whole-load fit always wins.
  const used = new Set<number>();
  const remaining = riders
    .filter((r) => split.has(r.id))
    .sort((a, b) => Number(pending.has(b.id)) - Number(pending.has(a.id)));
  for (const r of remaining) {
    const status = offers.get(r.id)!;
    const choices = suggestions(
      pool,
      r.capacity,
      split.get(r.id)!.filter((id) => !used.has(id)),
    ).filter((o) => {
      if (!passed(r, o)) return true;
      status.canReview = true;
      return false;
    });
    status.offer = choices.find((o) => signature(o.ids) === pending.get(r.id)) ?? choices[0];
    for (const id of status.offer?.ids ?? []) used.add(id);
  }
  for (const r of remaining) {
    const status = offers.get(r.id)!;
    const eligible = split.get(r.id)!;
    status.ids = eligible.filter((id) => !used.has(id) || status.offer?.ids.includes(id));
    if (!status.offer && eligible.some((id) => used.has(id))) status.standby = true;
  }
  return offers;
}
