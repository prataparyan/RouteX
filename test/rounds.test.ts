import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Papa from 'papaparse';
import { plan, snap } from '../network.ts';
import { planRound, roundComplete, startRound } from '../src/rounds.ts';
import { dispatch } from '../src/dispatch.ts';
import {
  sample,
  makeTimeline,
  playbackFrame,
  deliveryPlayer,
  advanceRoute,
  roundBreakdown,
} from '../src/simulation.ts';
import { extendRoute, type Attempt } from '../src/attempts.ts';
import type { Stop, StreetData } from '../shared.ts';
import { presets } from '../src/manifest.ts';

const geo: StreetData = JSON.parse(readFileSync('public/streets.json', 'utf8'));
const all = Papa.parse<Stop>(readFileSync('public/stops.csv', 'utf8'), {
  header: true,
  dynamicTyping: true,
  skipEmptyLines: true,
}).data;
const stops = [
  0,
  ...['CMH Road', 'Defence Colony', '80 Feet Road', 'Double Road', 'Indiranagar East'].map((name) =>
    all.findIndex((s) => s.name === name),
  ),
].map((i) => all[i]);
const trip = {
  stops,
  loop: true,
  start: '09:00',
  speed: 22,
  service: 3,
  price: 102,
  efficiency: 50,
  vehicle: { ...presets[1], traffic: 'Clear' as const, condition: 'Excellent' as const },
};

test('three deferred parcels use a shorter directed route from the current stop, with the original depot as finish', async () => {
  const base = await plan(trip);
  const order = base.optimized.order.filter(Boolean);
  const last = order.at(-1)!;
  const fifo = [order[0], order[2], order[3]];
  const attempts: Attempt[] = order.map((stop) => ({
    stop,
    outcome: fifo.includes(stop) ? 'retry' : 'delivered',
    wait: 12,
  }));
  assert.equal(roundComplete([...order, ...fifo], attempts.slice(0, -1), []), false);
  assert.equal(roundComplete([...order, ...fifo], attempts, []), true);
  const optimized = await planRound(trip, fifo, 5, base.snapped[last].node, last, plan);
  assert.deepEqual(optimized.order, [...fifo].reverse());
  assert.ok(optimized.round.exact);
  assert.ok(optimized.round.fifoMeters - optimized.round.meters > 300);
  assert.equal(optimized.legs[0].path[0], base.snapped[last].node);
  assert.equal(optimized.legs.at(-1)?.path.at(-1), base.snapped[0].node);
  assert.ok(optimized.round.seconds < optimized.round.fifoSeconds);
  const route = extendRoute(base.optimized, [...order, ...optimized.order], true, optimized.legs);
  const rounds = [optimized.round];
  const t = makeTimeline(route, geo.points, trip, [], undefined, attempts, 0, rounds);
  const review = deliveryPlayer(t, 'batch', 5, false, 120);
  assert.equal(review.phase, 'round');
  const refreshed = deliveryPlayer(t, 'batch', 5, false, 30, review);
  assert.equal(refreshed.rate, 120);
  assert.equal(refreshed.arrivedAt, review.arrivedAt);
  assert.deepEqual(advanceRoute(review, 2000, t), review);
  const time = optimized.round.readyAt;
  const now = playbackFrame(t, review, time + 18000);
  assert.equal(now.elapsed, t.legs[4].departure + 18);
  assert.equal(now.distance, t.legs[4].distance);
  assert.equal(now.load, 35);
  assert.equal(now.delivered, 2);
  assert.deepEqual(now.position?.point, geo.points[base.snapped[last].node]);
  const started = startRound(rounds, time + 18000);
  const moving = makeTimeline(route, geo.points, trip, [], undefined, attempts, 0, started);
  const driving = deliveryPlayer(moving, 'batch', 5, false, 120, review);
  assert.equal(driving.phase, 'playing');
  assert.equal(driving.elapsed, now.elapsed);
  const resumed = playbackFrame(moving, driving);
  assert.ok(Math.abs(resumed.liters - now.liters) < 1e-8);
  assert.ok(Math.abs(resumed.distance - now.distance) < 1e-6);
  const completed = [
    ...attempts,
    ...optimized.order.map((stop) => ({ stop, outcome: 'delivered' as const, wait: 30 })),
  ];
  const done = makeTimeline(route, geo.points, trip, [], undefined, completed, 5, started);
  const parts = roundBreakdown(done);
  assert.deepEqual(
    parts.map((p) => p.delivered),
    [2, 3],
  );
  assert.deepEqual(
    parts.map((p) => p.attempts),
    [5, 3],
  );
  assert.ok(Math.abs(parts[0].liters + parts[1].liters - done.liters) < 1e-8);
  assert.ok(Math.abs(parts[0].distance + parts[1].distance - done.distance) < 1e-5);
  assert.ok(Math.abs(parts[0].seconds + parts[1].seconds - done.seconds) < 1e-5);
  assert.ok(Math.abs(parts[1].seconds - (optimized.round.seconds + 90 + 5 + 18)) < 1e-5);
});

test('exact and heuristic routes avoid retrying the current customer first while keeping FIFO scores intact', async () => {
  for (const n of [1, 3, 12, 13, 50]) {
    const stops = [
      all[0],
      ...Array.from({ length: n }, (_, i) => (i === n - 1 ? all[1] : all[2 + (i % 7)])),
    ];
    const ids = stops.slice(1).map((_, i) => i + 1);
    const result = await planRound(
      { ...trip, stops, loop: false },
      ids,
      n,
      snap(all[1]).node,
      n,
      plan,
    );
    assert.equal(result.round.exact, n <= 12);
    assert.equal(result.round.avoidImmediate, n > 1);
    if (n > 1) assert.notEqual(result.order[0], n);
    assert.equal(result.legs.length, n);
    assert.deepEqual(new Set(result.order), new Set(ids));
    assert.ok(result.round.meters <= result.round.fifoMeters + 0.01);
  }
  await assert.rejects(
    plan({
      stops: [all[0], all[1]],
      loop: false,
      dispatch: { origin: snap(all[1]).node, priority: 0, disruptions: [], avoidFirst: 1 },
    }),
    /constraint/,
  );
});

test('repeated deferrals are optimized only after every parcel in the current round gets a turn', async () => {
  const deferred: Attempt[] = [1, 2, 3].map((stop) => ({ stop, outcome: 'retry', wait: 2 }));
  const { round, order } = await planRound(trip, [1, 2, 3], 3, snap(stops[3]).node, 3, plan);
  const rounds = startRound([round]);
  const secondPass = [1, 2, 3, ...order, order[0]];
  const attempts = [...deferred, deferred[order[0] - 1]];
  assert.equal(roundComplete(secondPass, attempts, rounds), false);
  attempts.push({ stop: order[1], outcome: 'failed', wait: 1 });
  assert.equal(roundComplete(secondPass, attempts, rounds), false);
  attempts.push({ stop: order[2], outcome: 'delivered', wait: 1 });
  assert.equal(roundComplete(secondPass, attempts, rounds), true);
  assert.equal(roundComplete(secondPass.slice(0, 6), attempts, rounds), false);
});

test('a cancellation that ends the first pass uses the next legal junction, preserving progress and payload', async () => {
  const result = await plan(trip);
  const order = result.optimized.order.filter(Boolean);
  const fifo = [order[0], order[2]];
  const extension = await plan({
    stops: [stops[order[4]], ...fifo.map((i) => stops[i]), stops[0]],
    loop: false,
  });
  const route = extendRoute(result.optimized, [...order, ...fifo], true, extension.original.legs);
  const attempts = order
    .slice(0, 4)
    .map((stop): Attempt => ({
      stop,
      outcome: fifo.includes(stop) ? 'retry' : 'delivered',
      wait: 4,
    }));
  const timeline = makeTimeline(route, geo.points, trip, [], undefined, attempts);
  const frame = sample(timeline, timeline.legs[3].departure + 13);
  const change = await dispatch(
    { route, result, frame, timeline, geo },
    { kind: 'cancel', stop: stops[order[4]] },
    plan,
  );
  const next = change.timeline;
  assert.equal(next.rounds.length, 1);
  assert.equal(next.rounds[0].count, 2);
  assert.equal(next.rounds[0].from, 4);
  const review = advanceRoute(
    { ...deliveryPlayer(next, 'batch', 4, false, 120), phase: 'playing' },
    0,
    next,
  );
  assert.equal(review.phase, 'round');
  const paused = playbackFrame(next, review, next.rounds[0].readyAt);
  assert.deepEqual(paused.position?.point, frame.position?.point);
  assert.equal(paused.load, frame.load);
  assert.equal(paused.liters, frame.liters);
  assert.ok(Math.abs(next.rounds[0].meters - (next.distance - frame.distance)) < 1e-6);
  assert.ok(
    Math.abs(next.rounds[0].seconds - (next.seconds - frame.elapsed - 2 * trip.service * 60)) <
      1e-6,
  );
});

test('the exact round agrees with exhaustive feasible first choices, including a warehouse return', async () => {
  const ids = [1, 2, 3, 4];
  const origin = snap(stops[4]).node;
  const result = await planRound(trip, ids, 5, origin, 4, plan);
  const alternatives = await Promise.all(
    ids.slice(0, -1).map((id) =>
      plan({
        stops: [stops[0], stops[id], ...ids.filter((j) => j !== id).map((j) => stops[j])],
        loop: true,
        dispatch: { origin, priority: 1, disruptions: [] },
      }),
    ),
  );
  assert.equal(result.round.avoidImmediate, true);
  assert.ok(
    Math.abs(result.round.meters - Math.min(...alternatives.map((a) => a.optimized.meters))) < 1e-5,
  );
  assert.equal(result.legs.at(-1)?.path.at(-1), snap(stops[0]).node);
});
