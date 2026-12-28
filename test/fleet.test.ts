import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  expiresAfter,
  matchFor,
  neighbourhoods,
  rejection,
  roster,
  type DispatchPool,
} from '../fleet.ts';
import { assign } from '../src/manifest.ts';
import { type Pool } from '../src/matching.ts';

const hub = { name: 'Hub', lat: 12.97, lng: 77.633, weight_kg: 0 };
function sample(): DispatchPool {
  const stops = [
    hub,
    ...[30, 40, 30, 20, 20].map((weight_kg, i) => ({
      ...hub,
      name: 'Stop ' + (i + 1),
      lng: i < 3 ? 77.63 : 77.66,
      weight_kg,
    })),
  ];
  const pool: Pool = {
    id: 'a',
    revision: 0,
    trip: { stops, loop: true, service: 3, start: '09:00', speed: 22, price: 102, efficiency: 50 },
    batches: [],
  };
  return { pool, owners: {} };
}
const van = { id: 'van', name: 'Delivery van', capacity: 100, declined: [] };
test('in an independent neighbourhood, the smaller rider can still take an intact 40 kg batch', () => {
  const s = sample();
  assert.deepEqual(
    neighbourhoods(s.pool).map((o) => o.weight),
    [100, 40],
  );
  const bike = matchFor(s, [van], 'bike', 40).status;
  assert.equal(bike.held[0].weight, 100);
  assert.deepEqual(bike.offer!.ids, [4, 5]);
  assert.equal(bike.single, true);
  assert.deepEqual(matchFor(s, [van], 'van', 100).status.offer!.ids, [1, 2, 3]);
});
test('busy riders, ineligible riders, and vehicles short by one gram never block a split', () => {
  const s = sample();
  const free = matchFor(s, [{ ...van, capacity: 99.999 }], 'bike', 35).status;
  assert.deepEqual(free.ids, [1, 2, 3]);
  assert.equal(free.offer!.weight, 30);
  s.excluded = { van: [2] };
  assert.deepEqual(matchFor(s, [van], 'bike', 35).status.ids, [1, 2, 3]);
  delete s.excluded;
  const trip = { ...s.pool.trip, stops: [hub, s.pool.trip.stops[4], s.pool.trip.stops[5]] };
  s.pool.batches.push({ ...assign(trip, 'Riya'), id: 'busy', ids: [4, 5] });
  s.owners.busy = 'van';
  assert.deepEqual(matchFor(s, [van], 'bike', 35).status.ids, [1, 2, 3]);
});
test('all suitable riders must decline the intact batch before smaller vehicles can claim it', () => {
  const s = sample();
  const second = { ...van, id: 'car', capacity: 200 };
  const passed = { ...van, declined: [rejection(s.pool, [1, 2, 3])] };
  assert.deepEqual(matchFor(s, [passed, second], 'bike', 35).status.ids, []);
  assert.deepEqual(
    matchFor(s, [passed, { ...second, declined: passed.declined }], 'bike', 35).status.ids,
    [1, 2, 3],
  );
  assert.equal(matchFor(s, [passed], 'van', 100).status.canReview, true);
});
test('expired and offline profiles cannot be revived by a stale heartbeat', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let time = 1000;
  const fleet = roster(db, () => time);
  fleet.save(van);
  time += expiresAfter - 1;
  assert.equal(fleet.pulse(van.id), true);
  time += 2;
  assert.equal(fleet.online().length, 1);
  time += expiresAfter;
  assert.equal(fleet.online().length, 0);
  assert.equal(fleet.pulse(van.id), false);
  fleet.save(van);
  fleet.offline(van.id);
  assert.equal(fleet.pulse(van.id), false);
  assert.deepEqual(fleet.online(), []);
});
