import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Papa from 'papaparse';
import { plan } from '../network.ts';
import type { Route, Stop, StreetData } from '../shared.ts';
import type { Trip } from '../src/utils.ts';
import { advance, initialPlayer, makeTimeline, play, rates, sample } from '../src/simulation.ts';

const trip: Trip = {
  speed: 36,
  efficiency: 10,
  price: 100,
  service: 1,
  start: '23:59',
  loop: true,
  stops: [
    { name: 'Hub', lat: 0, lng: 0 },
    { name: 'A', lat: 0.002, lng: 0.001 },
  ],
};
const testRoute: Route = {
  meters: 600,
  order: [0, 1, 0],
  legs: [
    { meters: 300, path: [0, 1, 2] },
    { meters: 300, path: [2, 1, 0] },
  ],
};
const timeline = makeTimeline(
  testRoute,
  [
    [0, 0],
    [0, 0.001],
    [0.002, 0.001],
  ],
  trip,
);
test('van interpolates by road length, turns corners and returns to the depot', () => {
  const east = sample(timeline, 5).position!;
  assert.ok(Math.abs(east.point[1] - 0.0005) < 1e-9);
  assert.equal(east.angle, 90);
  const north = sample(timeline, 20).position!;
  assert.equal(north.point[1], 0.001);
  assert.ok(Math.abs(north.point[0] - 0.001) < 1e-9);
  assert.equal(north.angle, 0);
  assert.equal(sample(timeline, 100).distance, 400);
  assert.deepEqual(sample(timeline, 120).position?.point, [0, 0]);
});
test('service holds position, distance and fuel until the delivery completes', () => {
  const a = sample(timeline, 30),
    b = sample(timeline, 89.99);
  assert.equal(a.serving, true);
  assert.equal(b.delivered, 0);
  assert.deepEqual(a.position, b.position);
  assert.equal(b.distance, 300);
  assert.equal(b.liters, 0.03);
  assert.equal(b.cost, 3);
  assert.equal(sample(timeline, 90).delivered, 1);
  assert.equal(sample(timeline, 90).leg?.stop, 0);
  assert.equal(timeline.seconds, 120);
});
test('duplicate destinations each receive service, even when no roads are traversed', () => {
  const same: Route = {
    meters: 0,
    order: [0, 1, 2],
    legs: [
      { meters: 0, path: [0] },
      { meters: 0, path: [0] },
    ],
  };
  const t = makeTimeline(same, [[0, 0]], { ...trip, loop: false });
  assert.equal(sample(t, 60).delivered, 1);
  assert.equal(sample(t, 60).leg?.stop, 2);
  assert.equal(sample(t, 130).delivered, 2);
  const instant = makeTimeline(same, [[0, 0]], { ...trip, service: 0 });
  assert.equal(sample(instant, 0).progress, 1);
  assert.equal(sample(instant, 0).delivered, 2);
  assert.equal(
    sample(makeTimeline({ order: [0], meters: 0, legs: [] }, [], trip), 0).position,
    null,
  );
});
test('pause, change rate, restart and switch modes without leaking progress', () => {
  let state = advance(play(initialPlayer, 'original'), 1, 120);
  assert.equal(state.elapsed, 30);
  state = advance({ ...state, phase: 'paused' }, 100, 120);
  assert.equal(state.elapsed, 30);
  state = advance({ ...state, rate: 10, phase: 'playing' }, 2, 120);
  assert.equal(state.elapsed, 50);
  const restart = play(state, 'original');
  assert.equal(restart.elapsed, 0);
  assert.equal(restart.rate, 10);
  const switched = play(state, 'optimized');
  assert.equal(switched.elapsed, 0);
  assert.ok(!switched.finished.original);
});
test('Auto Compare transitions once and manual runs can finish in either order', () => {
  const first = advance(play(initialPlayer, 'original', true), 10, 120);
  assert.equal(first.mode, 'optimized');
  assert.equal(first.phase, 'playing');
  assert.equal(first.elapsed, 0);
  assert.deepEqual(first.finished, { original: true });
  const second = advance(first, 10, 80);
  assert.equal(second.phase, 'finished');
  assert.equal(second.elapsed, 80);
  assert.deepEqual(second.finished, { original: true, optimized: true });
  assert.deepEqual(play(second, 'original', true).finished, {});
  const manual = advance(play(initialPlayer, 'optimized'), 10, 80);
  assert.equal(manual.phase, 'finished');
  assert.deepEqual(advance(play(manual, 'original'), 10, 120).finished, second.finished);
});
test('each rate produces the same trip statistics on both actual sample paths', async () => {
  const stops = Papa.parse<Stop>(readFileSync('public/stops.csv', 'utf8'), {
    header: true,
    dynamicTyping: true,
    skipEmptyLines: true,
  }).data;
  const { points }: StreetData = JSON.parse(readFileSync('public/streets.json', 'utf8'));
  const defaults = { ...trip, stops, speed: 22, service: 3, efficiency: 14, price: 102 };
  const result = await plan({ stops, loop: true });
  for (const mode of ['original', 'optimized'] as const) {
    const route = result[mode];
    const t = makeTimeline(route, points, defaults);
    for (const rate of rates) {
      const start = play({ ...initialPlayer, rate }, mode);
      const mid = advance(start, 600 / rate, t.seconds);
      assert.deepEqual(sample(t, mid.elapsed), sample(t, 600));
      const end = sample(t, advance(mid, 10000, t.seconds).elapsed);
      assert.equal(end.distance, route.meters);
      assert.equal(end.delivered, 8);
      assert.equal(end.cost.toFixed(2), mode === 'original' ? '135.73' : '59.83');
      assert.equal(Math.round(end.elapsed / 60), mode === 'original' ? 75 : 46);
      assert.equal(end.progress, 1);
    }
  }
});
