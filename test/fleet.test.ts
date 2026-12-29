import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  expiresAfter,
  dispatch,
  maximumMatching,
  type VehicleEntry,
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
function matchFor(s: DispatchPool, riders: VehicleEntry[], key: string, capacity: number) {
  const group = riders.some((r) => r.id === key)
    ? riders
    : [...riders, { id: key, capacity, name: key, declined: [] }];
  return { status: dispatch(s, group).get(key)! };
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

test('global matching reserves the scarce 50 kg fit even when both riders rank 30 kg first', () => {
  const state = sample();
  state.pool.trip.stops.pop();
  [10, 10, 10, 50].forEach((w, i) => (state.pool.trip.stops[i + 1].weight_kg = w));
  const scooter = { ...van, id: 'a', capacity: 30, since: 2000 };
  const bike = { ...van, id: 'b', capacity: 50, since: 1000 };
  const result = dispatch(state, [bike, scooter], new Map([['b', '1,2,3']]));
  assert.deepEqual(result.get('a')?.offer?.ids, [1, 2, 3]);
  assert.deepEqual(result.get('b')?.offer?.ids, [4]);
});
test('equal vehicles favor the longest waiting rider independent of arrival in the array', () => {
  const s = sample();
  s.pool.trip.stops.length = 4;
  const a = { ...van, id: 'a', since: 2 },
    b = { ...van, id: 'b', since: 1 };
  const offers = dispatch(s, [a, b]);
  assert.equal(offers.get('b')?.offer?.weight, 100);
  assert.equal(offers.get('a')?.standby, true);
  assert.equal(offers.get('a')?.offer, undefined);
});
test('maximum cardinality precedes cost, with reverse paths and disconnected riders', () => {
  assert.deepEqual(
    maximumMatching([
      [0n, 15n],
      [1n, null],
      [null, null],
    ]),
    [1, 0, -1],
  );
  assert.deepEqual(
    maximumMatching([
      [2n, 3n],
      [1n, 15n],
    ]),
    [1, 0],
  );
  assert.deepEqual(maximumMatching([]), []);
});
test('two smaller vehicles get distinct offers and cannot plan over the other offer', () => {
  const state = sample();
  state.pool.trip.stops.length = 4;
  const results = dispatch(state, [
    { ...van, id: 'a', capacity: 40 },
    { ...van, id: 'b', capacity: 40 },
  ]);
  const a = results.get('a')!,
    b = results.get('b')!;
  assert.ok(a.offer && b.offer);
  assert.ok(a.offer.ids.every((id) => !b.ids.includes(id)));
  assert.ok(b.offer.ids.every((id) => !a.ids.includes(id)));
});

test('the assignment solver matches exhaustive search on small irregular fleets', () => {
  let seed = 31;
  function next() {
    seed = (seed * 48271) % 2147483647;
    return seed;
  }
  for (let sample = 0; sample < 60; sample++) {
    const n = 1 + (next() % 5),
      m = 1 + (next() % 5);
    const costs = Array.from({ length: n }, () =>
      Array.from({ length: m }, () => (next() % 3 === 0 ? null : BigInt(next() % 17))),
    );
    const actual = maximumMatching(costs);
    const taken = actual.filter((j) => j !== -1);
    assert.equal(taken.length, new Set(taken).size);
    let bestCount = -1,
      bestCost = 0n;
    function visit(i: number, mask: number, count: number, cost: bigint) {
      if (i === n) {
        if (count > bestCount || (count === bestCount && cost < bestCost)) {
          bestCount = count;
          bestCost = cost;
        }
        return;
      }
      visit(i + 1, mask, count, cost);
      costs[i].forEach((v, j) => {
        if (v !== null && !(mask & (1 << j))) visit(i + 1, mask | (1 << j), count + 1, cost + v);
      });
    }
    visit(0, 0, 0, 0n);
    assert.equal(taken.length, bestCount);
    assert.equal(
      actual.reduce((c, j, i) => (j < 0 ? c : c + costs[i][j]!), 0n),
      bestCost,
    );
  }
});
