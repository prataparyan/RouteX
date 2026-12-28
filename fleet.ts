import type { DatabaseSync } from 'node:sqlite';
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
}

interface VehicleEntry {
  id: string;
  name: string;
  capacity: number;
  declined: string[];
}
export const expiresAfter = 90_000;

// Availability lives outside the manifest. A heartbeat must never change the
// pool revision, rewrite delivery history, or resurrect an offline profile.
export function roster(db: DatabaseSync, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS rider_availability (
    id TEXT PRIMARY KEY, vehicle TEXT NOT NULL, capacity REAL NOT NULL,
    expires INTEGER NOT NULL, declined TEXT NOT NULL)`);
  const upsert = db.prepare(`INSERT OR REPLACE INTO rider_availability
    (id,vehicle,capacity,expires,declined) VALUES(?,?,?,?,?)`);
  const remove = db.prepare('DELETE FROM rider_availability WHERE id=?');
  const renew = db.prepare('UPDATE rider_availability SET expires=? WHERE id=? AND expires>?');
  const active = db.prepare(
    'SELECT id, vehicle, capacity, declined FROM rider_availability WHERE expires>? ORDER BY capacity,id',
  );
  const cleanup = db.prepare('DELETE FROM rider_availability WHERE expires<=?');
  function save(entry: VehicleEntry) {
    const time = now();
    cleanup.run(time);
    upsert.run(
      entry.id,
      entry.name,
      entry.capacity,
      time + expiresAfter,
      JSON.stringify(entry.declined),
    );
  }
  function online(): VehicleEntry[] {
    return active
      .all(now())
      .map((r) => ({
        id: String(r.id),
        name: String(r.vehicle),
        capacity: Number(r.capacity),
        declined: JSON.parse(String(r.declined)),
      }));
  }
  return {
    save,
    online,
    offline: (id: string) => remove.run(id),
    pulse: (id: string) => {
      const time = now();
      return !!renew.run(time + expiresAfter, id, time).changes;
    },
  };
}

// Form non-overlapping neighbourhoods BEFORE applying any rider capacity.
// A capacity-limited suggestion cannot determine its own priority threshold.
export function neighbourhoods(pool: Pool) {
  const result: Offer[] = [];
  let left = available(pool);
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

export function matchFor(
  state: DispatchPool,
  entries: VehicleEntry[],
  key: string,
  capacity: number,
) {
  const { pool, owners, excluded } = state;
  const busy = new Set(pool.batches.filter((b) => !complete(b)).map((b) => owners[b.id]));
  const others = entries.filter((v) => v.id !== key && !busy.has(v.id));
  const declined = entries.find((v) => v.id === key)?.declined ?? [];
  const excludedFor = (id: string, parcel: number) => !!excluded?.[id]?.includes(parcel);
  const whole: Offer[] = [],
    split: number[] = [];
  const held: MatchStatus['held'] = [];
  let rejected = false;
  for (const batch of neighbourhoods(pool)) {
    const { ids, weight } = batch;
    const eligible = ids.filter((i) => !excludedFor(key, i));
    if (!eligible.length) continue;
    const ref = rejection(pool, ids);
    if (declined.includes(ref)) {
      rejected = true;
      continue;
    }
    if (eligible.length === ids.length && capacity >= weight) {
      whole.push(batch);
      continue;
    }
    const fit = others.find(
      (v) =>
        v.capacity >= weight &&
        !v.declined.includes(ref) &&
        ids.every((i) => !excludedFor(v.id, i)),
    );
    if (fit) {
      held.push({ weight, vehicle: fit.name, capacity: fit.capacity, ids });
    } else split.push(...eligible);
  }
  // A rider who can serve an intact batch sees it before any partial offers.
  // Distinct neighbourhoods without a suitable vehicle remain open for splitting.
  const ids = split.sort((a, b) => a - b);
  const partial = suggestions(pool, capacity, ids).filter((o) => {
    if (!declined.includes(rejection(pool, o.ids))) return true;
    rejected = true;
    return false;
  });
  const offers = whole.length ? whole : partial;
  const candidates = whole.length ? whole[0].ids : ids;
  const status: MatchStatus = {
    ids: candidates,
    offer: offers[0],
    single: whole.length > 0,
    held,
    canReview: rejected,
  };
  return { status, offers };
}
