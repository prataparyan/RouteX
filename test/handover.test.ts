import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stats, type Attempt } from '../src/attempts.ts';
import type { Route } from '../shared.ts';
import type { Trip } from '../src/utils.ts';
import {
  advanceRoute,
  confirmPreview,
  deliveryPlayer,
  initialPlayer,
  makeTimeline,
  play,
  playbackFrame,
  rates,
} from '../src/simulation.ts';

const trip: Trip = {
  speed: 36,
  service: 1,
  loop: true,
  price: 100,
  efficiency: 20,
  start: '09:00',
  stops: [
    { name: 'Hub', lat: 0, lng: 0, weight_kg: 0 },
    { name: 'A', lat: 0, lng: 0.001, weight_kg: 7 },
    { name: 'B', lat: 0, lng: 0.001, weight_kg: 3 },
  ],
};
function make(loop = true, service = 1) {
  const route: Route = {
    order: loop ? [0, 2, 1, 0] : [0, 2, 1],
    meters: loop ? 200 : 100,
    legs: [
      { meters: 100, path: [0, 1] },
      { meters: 0, path: [1] },
      ...(loop ? [{ meters: 100, path: [1, 0] }] : []),
    ],
  };
  return makeTimeline(
    route,
    [
      [0, 0],
      [0, 0.001],
    ],
    { ...trip, loop, service },
  );
}
test('no animation frame can skip a pending delivery even at high speed', () => {
  const t = make();
  for (const rate of rates) {
    const run = deliveryPlayer(t, 'batch', 0, false, rate);
    const wait = advanceRoute(run, 10000, t);
    assert.equal(wait.phase, 'waiting');
    assert.equal(wait.elapsed, 10);
    assert.equal(advanceRoute(wait, 10000, t), wait);
    assert.equal(confirmPreview(wait, t), wait);
    const before = playbackFrame(t, wait);
    assert.equal(before.leg?.stop, 2);
    assert.equal(before.delivered, 0);
    assert.equal(before.load, 10);
    assert.equal(before.distance, 100);
    const restored = deliveryPlayer(t, 'batch', 0, false, 1, wait);
    assert.deepEqual(restored, wait);
    const next = deliveryPlayer(t, 'batch', 1, false, rate, wait);
    assert.equal(next.elapsed, 70);
    assert.equal(next.phase, 'waiting');
    assert.equal(playbackFrame(t, next).load, 7);
    assert.equal(playbackFrame(t, next).liters, before.liters);
  }
});
test('the depot is a separate confirmation after all package handovers', () => {
  const t = make();
  const back = deliveryPlayer(t, 'batch', 2, false, 30);
  assert.equal(back.elapsed, 130);
  assert.equal(back.phase, 'playing');
  const pending = advanceRoute(back, 50, t);
  assert.equal(pending.phase, 'waiting');
  const atDepot = playbackFrame(t, pending);
  assert.equal(atDepot.leg?.stop, 0);
  assert.equal(atDepot.delivered, 2);
  assert.equal(atDepot.load, 0);
  assert.equal(atDepot.distance, 200);
  const done = deliveryPlayer(t, 'batch', 2, true, 30, pending);
  assert.equal(done.phase, 'finished');
  assert.equal(playbackFrame(t, done).progress, 1);
});
test('one-way runs with zero service still need both handovers at a shared address', () => {
  const t = make(false, 0);
  const a = advanceRoute(deliveryPlayer(t, 'batch', 0, false, 120), 100, t);
  const b = deliveryPlayer(t, 'batch', 1, false, 120, a);
  const end = deliveryPlayer(t, 'batch', 2, false, 120, b);
  assert.equal(a.phase, 'waiting');
  assert.equal(b.phase, 'waiting');
  assert.equal(end.phase, 'finished');
  assert.deepEqual(
    [a, b, end].map((p) => playbackFrame(t, p).load),
    [10, 7, 0],
  );
  assert.deepEqual(
    [a, b, end].map((p) => playbackFrame(t, p).delivered),
    [0, 1, 2],
  );
});
test('a manual preview stops on arrival, advances only one package per click and resets on replay', () => {
  const t = make(false);
  const first = advanceRoute(play(initialPlayer, 'original'), 1e6, t);
  assert.equal(first.elapsed, 10);
  assert.equal(first.phase, 'waiting');
  const second = advanceRoute(confirmPreview(first, t), 1e6, t);
  assert.equal(second.elapsed, 70);
  assert.equal(second.phase, 'waiting');
  assert.equal(playbackFrame(t, second).load, 7);
  const end = confirmPreview(second, t);
  assert.equal(end.phase, 'finished');
  assert.equal(play(end, 'optimized').visited, 0);
  const auto = advanceRoute(play(initialPlayer, 'original', true), 1e6, t);
  assert.equal(auto.mode, 'optimized');
  assert.equal(auto.phase, 'playing');
});

test('waiting is real time even after refresh at 120x, with stationary distance, fuel and payload', () => {
  const timeline = make();
  const wait = advanceRoute(deliveryPlayer(timeline, 'id', 0, false, 120), 1, timeline, 1000);
  const before = playbackFrame(timeline, wait, 1000);
  const restored = deliveryPlayer(timeline, 'id', 0, false, 1, wait);
  const later = playbackFrame(timeline, restored, 421000);
  assert.equal(later.elapsed - before.elapsed, 420);
  assert.equal(restored.rate, 120);
  assert.equal(later.delivered, 0);
  assert.equal(later.load, before.load);
  assert.equal(later.liters, before.liters);
  assert.deepEqual(later.position, before.position);
  assert.equal(later.distance, before.distance);
});

test('recorded waits replace estimates and only successful drops reduce payload or change mileage', () => {
  const route: Route = {
    order: [0, 1, 2, 1, 0],
    meters: 400,
    legs: [
      { path: [0, 1], meters: 100 },
      { path: [1, 2], meters: 100 },
      { path: [2, 1], meters: 100 },
      { path: [1, 0], meters: 100 },
    ],
  };
  const attempts: Attempt[] = [
    { stop: 1, outcome: 'retry', wait: 5 },
    { stop: 2, outcome: 'failed', reason: 'Incorrect address', wait: 420 },
    { stop: 1, outcome: 'delivered', wait: 10 },
  ];
  const t = makeTimeline(
    route,
    [
      [0, 0],
      [0, 0.001],
      [0, 0.002],
    ],
    {
      ...trip,
      vehicle: {
        name: 'Test',
        capacity: null,
        condition: 'Excellent',
        traffic: 'Clear',
        threshold: 0,
        loss: 10,
      },
    },
    [],
    undefined,
    attempts,
    3,
  );
  assert.deepEqual(
    t.legs.map((l) => l.arrival),
    [10, 25, 455, 475],
  );
  assert.equal(t.seconds, 478);
  assert.equal(t.drops, 2);
  assert.equal(t.delivered, 1);
  assert.equal(playbackFrame(t, deliveryPlayer(t, 'id', 2, false, 120)).load, 10);
  const back = playbackFrame(t, deliveryPlayer(t, 'id', 3, false, 120));
  assert.equal(back.load, 3);
  assert.equal(back.delivered, 1);
  assert.equal(back.efficiency, 20);
  const done = playbackFrame(t, deliveryPlayer(t, 'id', 3, true, 120));
  assert.equal(done.load, 0);
  assert.equal(done.delivered, 1);
  assert.ok(Math.abs(done.liters - (0.3 / (20 * 0.9 ** 2) + 0.1 / 20)) < 1e-10);
  assert.deepEqual(stats(attempts, 2), {
    first: 0,
    failed: 1,
    queued: 0,
    pending: 0,
    wait: 435,
    delivered: 1,
  });
});
