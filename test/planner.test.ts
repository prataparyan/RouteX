import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Papa from 'papaparse';
import { planTrips, partition } from '../planner.ts';
import { available, type Pool, type Rider } from '../src/matching.ts';
import { presets } from '../src/manifest.ts';
import type { Stop } from '../shared.ts';
const stops = Papa.parse<Stop>(readFileSync('public/stops.csv', 'utf8'), {
  header: true,
  dynamicTyping: true,
  skipEmptyLines: true,
}).data;
const trip = {
  stops,
  loop: true,
  start: '09:00',
  service: 3,
  price: 102,
  speed: 22,
  efficiency: 50,
};
const pool: Pool = { id: 'test', revision: 0, trip, batches: [] };
const rider = (availableKg: number): Rider => ({
  name: 'A',
  speed: 22,
  price: 102,
  efficiency: 50,
  vehicle: { ...presets[1], condition: 'Excellent', traffic: 'Clear', availableKg },
});
test('35 kg sample uses three trips and saves 2.57 km, while 50 kg matches sequential batching', async () => {
  for (const capacity of [35, 50]) {
    const a = await planTrips(pool, rider(capacity), available(pool));
    assert.deepEqual(a.trips.flatMap((t) => t.ids).sort(), available(pool));
    for (const t of a.trips) {
      assert.ok(t.weight <= capacity);
      assert.equal(t.order.length, t.ids.length);
      assert.equal(t.path[0], t.path.at(-1));
      assert.ok(t.seconds > t.ids.length * 180);
      assert.equal(t.cost, 102 * t.liters);
    }
    assert.equal(a.exact, true);
    assert.equal(a.alternative?.name, 'Petrol car');
    assert.equal(a.trips.length, capacity === 35 ? 3 : 2);
    assert.equal(a.baseline.count, capacity === 35 ? 4 : 2);
    assert.equal(
      Math.round(a.baseline.meters - a.trips.reduce((s, t) => s + t.meters, 0)),
      capacity === 35 ? 2573 : 0,
    );
  }
});
test('the only open leg is the last trip, oversized parcels and claimed rows are excluded', async () => {
  const p = { ...pool, trip: { ...trip, loop: false } };
  const a = await planTrips(p, rider(15), available(pool).slice(1));
  assert.deepEqual(a.skipped, [6]);
  assert.deepEqual(a.trips.flatMap((t) => t.ids).sort(), [2, 3, 4, 5, 7, 8]);
  assert.ok(a.trips.slice(0, -1).every((t) => t.loop));
  assert.equal(a.trips.at(-1)?.loop, false);
  const b = await planTrips(p, rider(1), available(p));
  assert.equal(b.trips.length, 0);
  assert.deepEqual(b.skipped, available(p));
});
test('a nearby group requires a common centre, not a chain of distant neighbours', () => {
  const ids = [0, 1, 2, 3, 4];
  const d = ids.map((i) => ids.map((j) => Math.abs(i - j)));
  const near = d.map((row) => row.map((v) => v <= 1));
  assert.equal(partition([0, 1, 1, 1, 1], d, near, 6, true, []).length, 2);
  assert.equal(partition([0, 1, 1, 1], d, near, 6, true, []).length, 1);
});
test('asymmetric costs use the cheapest open final trip and obey capacity in grams', () => {
  const d = [
    [0, 1, 2, 3],
    [1, 0, 1, 2],
    [2, 1, 0, 3],
    [100, 100, 100, 0],
  ];
  const near = d.map((row) => row.map(() => true));
  const a = partition([0, 200, 100, 300], d, near, 300, false, []);
  assert.deepEqual(a, [[1, 2], [3]]);
});
test('the 12/13 cutoff and large plans preserve all parcel IDs, even at repeated locations', async () => {
  for (const count of [12, 13, 50]) {
    const p = {
      ...pool,
      trip: {
        ...trip,
        stops: [
          stops[0],
          ...Array.from({ length: count }, (_, i) => ({ ...stops[(i % 8) + 1], weight_kg: 5.005 })),
        ],
      },
    };
    const a = await planTrips(p, rider(30.03), available(p), false);
    assert.equal(a.exact, count <= 12);
    assert.deepEqual(
      a.trips.flatMap((t) => t.ids).sort((a, b) => a - b),
      available(p),
    );
    assert.ok(a.trips.every((t) => t.weight <= 30.03));
    assert.ok(a.trips.length <= a.baseline.count);
    if (a.trips.length === a.baseline.count)
      assert.ok(a.trips.reduce((s, t) => s + t.meters, 0) <= a.baseline.meters + 1e-5);
  }
});

import { prioritize, deliveryRoute } from '../src/priority.ts';
import { plan, roadPoints } from '../network.ts';
import { sample, makeTimeline } from '../src/simulation.ts';
import { type Assignment } from '../src/manifest.ts';

test('a saved priority during a retry round keeps the first pass, load, fuel and current position', async () => {
  const jobTrip = { ...trip, stops: stops.slice(0, 4), vehicle: rider(50).vehicle };
  const initial = (await plan(jobTrip)).optimized;
  const ids = initial.order.filter(Boolean);
  const tail = await plan({
    stops: [jobTrip.stops[ids[2]], ...ids.map((i) => jobTrip.stops[i]), stops[0]],
    loop: false,
  });
  const b: Assignment = {
    partner: 'A',
    trip: jobTrip,
    confirmed: [],
    returned: false,
    order: [...ids, ...ids],
    tail: tail.original.legs,
    attempts: ids.map((stop) => ({ stop, outcome: 'retry', wait: 3 })),
    rounds: [
      {
        from: 3,
        count: 3,
        exact: true,
        wait: 4,
        readyAt: 0,
        fifoMeters: 0,
        meters: 0,
        fifoSeconds: 0,
        seconds: 0,
        avoidImmediate: false,
      },
    ],
  };
  const timeline = (job: Assignment) =>
    makeTimeline(
      deliveryRoute(job, initial),
      roadPoints,
      jobTrip,
      [],
      undefined,
      job.attempts,
      0,
      job.rounds,
    );
  const first = timeline(b);
  const elapsed = first.legs[2].departure + 16;
  const before = sample(first, elapsed, 3);
  const updated = await prioritize(b, ids[2], elapsed, roadPoints, plan);
  const after = sample(timeline(updated), elapsed, 3);
  assert.deepEqual(updated.order!.slice(0, 4), [...ids, ids[2]]);
  assert.equal(after.load, before.load);
  assert.equal(after.distance, before.distance);
  assert.equal(after.liters, before.liters);
  assert.deepEqual(after.position, before.position);
  assert.deepEqual(updated.rounds, b.rounds);
});
