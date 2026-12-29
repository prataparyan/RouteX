import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Papa from 'papaparse';
import { plan, streetMap as geo } from '../network.ts';
import { meters, type Stop } from '../shared.ts';
import { recordIncident, retryPlan } from '../incidents.ts';
import { presets, remainingLoad, confirmStop, history, type Assignment } from '../src/manifest.ts';
import { deliveryTimeline, deliveryRoute, prioritize } from '../src/priority.ts';
import { deliveryPlayer, sample } from '../src/simulation.ts';
import { upcomingRoads } from '../src/dispatch.ts';
import type { Issue } from '../src/incidents.ts';

const stops = Papa.parse<Stop>(readFileSync('public/stops.csv', 'utf8'), {
  header: true,
  skipEmptyLines: true,
  dynamicTyping: true,
}).data;
const trip = {
  stops,
  loop: true,
  speed: 22,
  start: '09:00',
  price: 102,
  efficiency: 15,
  service: 3,
  vehicle: { ...presets[4], traffic: 'Clear', condition: 'Excellent' } as const,
};
const result = await plan(trip);
function start(): Assignment {
  return {
    partner: 'Aryan',
    trip,
    returned: false,
    order: result.optimized.order.filter(Boolean),
    confirmed: [],
  };
}
const timeline = (b: Assignment) => deliveryTimeline(b, result.optimized, geo.points);
const sampleAt = (b: Assignment, at: number) => sample(timeline(b), at, history(b).length);
const update = (b: Assignment, elapsed: number, issue: Issue, now = 1000) =>
  recordIncident(b, { elapsed, rate: 120, issue }, plan, now);
const near = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-6, x + ' vs ' + y);

test('a mid-edge traffic or condition update applies only to the undriven fraction', async () => {
  const b = start();
  const at = 21.1;
  const frame = sampleAt(b, at);
  const congested = await update(b, at, { kind: 'traffic', level: 'Heavy' });
  const f = sampleAt(congested, at);
  near(f.distance, frame.distance);
  near(f.liters, frame.liters);
  near(f.speed, 22 * 0.4);
  near(f.efficiency, frame.efficiency * 0.65);
  const moving = sampleAt(congested, at + 4);
  near(moving.distance - f.distance, (22 * 0.4 * 4) / 3.6);
  const damaged = await update(congested, at + 4, { kind: 'condition', condition: 'Poor' });
  const changed = sampleAt(damaged, at + 4);
  near(changed.liters, moving.liters);
  near(changed.efficiency, moving.efficiency * 0.75);
  const cleared = await update(damaged, at + 5, { kind: 'traffic', level: 'Clear' });
  near(sampleAt(cleared, at + 6).speed, 22);
  near(sampleAt(cleared, at + 4).liters, moving.liters);
  assert.deepEqual(cleared.trip, b.trip);
});

test('the marker, rider speed and traffic label change together on entering and leaving a busy road', async () => {
  const b = start();
  const roads = upcomingRoads({
    frame: sampleAt(b, 3),
    geo,
    result,
    timeline: timeline(b),
    route: result.optimized,
  });
  const road = roads.find((r) => r.name === 'Professor UR Rao Road')!.road;
  const t = timeline(await update(b, 3, { kind: 'traffic', road, level: 'Heavy' }));
  // Sample straight stretches before, on and after the congested section en route to Domlur.
  for (const [at, level, speed] of [
    [10, 'Clear', 22],
    [80, 'Heavy', 8.8],
    [220, 'Clear', 22],
  ] as const) {
    const frame = sample(t, at);
    const next = sample(t, at + 1);
    assert.equal(frame.trafficLevel, level);
    near(frame.speed, speed);
    near((next.distance - frame.distance) * 3.6, speed);
    const moved = meters(frame.position!.point, next.position!.point);
    assert.ok(Math.abs(moved * 3.6 - speed) < 0.01);
  }
});

test('two real-time repairs preserve odometer, payload, fuel and position after reload', async () => {
  const a = start();
  const b = confirmStop(a, a.order![0]);
  const at = timeline(b).legs[0].departure + 7;
  const initial = sampleAt(b, at);
  const stop = await update(b, at, { kind: 'repair' });
  const ready = await update(stop, at, { kind: 'ready', condition: 'Average' }, 61000);
  const stoppedAgain = await update(ready, at + 65, { kind: 'repair' }, 62000);
  const done = await update(stoppedAgain, at + 65, { kind: 'ready', condition: 'Good' }, 72000);
  const t = timeline(JSON.parse(JSON.stringify(done)));
  near(t.seconds, timeline(b).seconds + 70);
  for (const offset of [0, 5, 20, 59, 60]) {
    const current = sample(t, at + offset, 1);
    near(current.distance, initial.distance);
    near(current.liters, initial.liters);
    assert.deepEqual(current.position?.point, initial.position?.point);
    assert.equal(current.load, 85);
  }
  near(sample(t, at + 68, 1).distance, sample(t, at + 75, 1).distance);
  near(sample(t, at + 76, 1).distance, initial.distance + (22 * 6) / 3.6);
});

test('local traffic and closures respect priority, preserve completed visits and never alter other batches', async () => {
  const a = start();
  const first = confirmStop(a, a.order![0]);
  const at = timeline(first).legs[0].departure + 9;
  const b = await prioritize(first, first.order!.at(-1)!, at, geo.points, plan);
  const frame = sampleAt(b, at);
  const state = {
    frame,
    geo,
    result,
    timeline: timeline(b),
    route: deliveryRoute(b, result.optimized),
  };
  const roads = upcomingRoads(state);
  const road = roads.find((r) => r.distance > 350)!.road;
  const slowed = await update(b, at, { kind: 'traffic', road, level: 'Severe' });
  assert.equal(slowed.order![1], b.order![1]);
  const closed = await update(slowed, at, { kind: 'block', road });
  near(sampleAt(closed, at).distance, frame.distance);
  near(sampleAt(closed, at).liters, frame.liters);
  assert.deepEqual(closed.confirmed, b.confirmed);
  assert.equal(remainingLoad(closed), 85);
  assert.equal(start().disruptions, undefined);
  const rest = timeline(closed).ids.slice(frame.position!.vertex + 1);
  const nodes = geo.roads[road][1];
  for (let i = 1; i < rest.length; i++)
    for (let j = 1; j < nodes.length; j++) {
      assert.ok(!(rest[i - 1] === nodes[j - 1] && rest[i] === nodes[j]));
      assert.ok(!(rest[i - 1] === nodes[j] && rest[i] === nodes[j - 1]));
    }
  const restored = await update(closed, at, { kind: 'clear', road });
  assert.deepEqual(restored.disruptions, []);
  assert.equal(restored.order![1], b.order![1]);
});

test('an isolated address is held with its load until the road reopens, without a false arrival', async () => {
  const b = start();
  const target = result.snapped[1].node;
  const road = geo.roads.findIndex(([, nodes]) => nodes.includes(target));
  const closed = await update(b, 5, { kind: 'block', road });
  assert.ok(closed.inaccessible?.includes(1));
  assert.ok(closed.blockedFrom! > 0);
  let next = closed;
  for (const id of closed.order!.slice(0, closed.blockedFrom)) next = confirmStop(next, id);
  const t = timeline(next);
  const player = deliveryPlayer(t, 'batch', history(next).length, false, 120);
  assert.equal(player.phase, 'paused');
  assert.ok(remainingLoad(next) >= 20);
  const cleared = await update(next, player.elapsed, { kind: 'clear', road });
  assert.equal(cleared.inaccessible, undefined);
  assert.equal(cleared.order![history(next).length], 1);
  near(sampleAt(cleared, player.elapsed).distance, sampleAt(next, player.elapsed).distance);
  assert.equal(timeline(cleared).ids.at(-1), result.snapped[0].node);
});

test('the return leg can be replanned and held for repair after the final customer', async () => {
  let b = start();
  for (const id of b.order!) b = confirmStop(b, id);
  const at = timeline(b).legs.at(-2)!.departure + 1;
  const changed = await update(b, at, { kind: 'traffic', level: 'Moderate' });
  const stop = await update(changed, at, { kind: 'repair' });
  const ready = await update(stop, at, { kind: 'ready', condition: 'Good' }, 21000);
  assert.deepEqual(ready.confirmed, b.confirmed);
  assert.equal(timeline(ready).legs.at(-1)!.stop, 0);
  assert.equal(timeline(ready).ids.at(-1), result.snapped[0].node);
  near(sampleAt(ready, at + 20).distance, sampleAt(b, at).distance);
});

test('a retry cut off during the first pass waits for road access before a new round', async () => {
  const a = start();
  const id = a.order![0];
  const attempted = confirmStop(a, id, { stop: id, outcome: 'retry', wait: 4 });
  const end = a.order!.at(-1)!;
  attempted.tail = (
    await plan({ stops: [trip.stops[end], trip.stops[id], trip.stops[0]], loop: false })
  ).original.legs;
  const firstTwo = confirmStop(attempted, a.order![1]);
  const at = timeline(firstTwo).legs[1].departure + 2;
  const road = geo.roads.findIndex(([, nodes]) => nodes.includes(result.snapped[id].node));
  let blocked = await update(firstTwo, at, { kind: 'block', road });
  assert.ok(blocked.inaccessible?.includes(id));
  for (const stop of blocked.order!.slice(2, -1)) blocked = confirmStop(blocked, stop);
  const held = await retryPlan(blocked, plan);
  assert.equal(held.blockedFrom, 8);
  assert.equal(remainingLoad(held), 15);
  assert.equal(held.rounds, undefined);
  const restored = await update(held, timeline(held).legs[7].departure, { kind: 'clear', road });
  assert.equal(restored.rounds?.[0].count, 1);
  assert.equal(restored.order!.at(-1), id);
  assert.equal(timeline(restored).legs[8].stop, id);
  assert.equal(restored.blockedFrom, undefined);
  assert.equal(history(restored).length, 8);
});

test('clearing one road keeps other reports, clearing the trip still preserves road closures', async () => {
  const b = start();
  const at = 18;
  const snapshot = {
    frame: sampleAt(b, at),
    geo,
    result,
    timeline: timeline(b),
    route: result.optimized,
  };
  const road = upcomingRoads(snapshot)[0].road;
  const congested = await update(b, at, { kind: 'traffic', road, level: 'Severe' });
  const slower = await update(congested, at, { kind: 'traffic', level: 'Moderate' });
  const one = await update(slower, at, { kind: 'traffic', road, level: 'Clear' });
  assert.deepEqual(one.disruptions, []);
  assert.equal(sampleAt(one, at + 1).trafficLevel, 'Moderate');
  near(sampleAt(one, at + 1).speed, 0.7 * trip.speed);
  const roads = upcomingRoads({
    ...snapshot,
    timeline: timeline(slower),
    frame: sampleAt(slower, at),
  });
  const block = roads.find((r) => r.road !== road && r.distance > 300)!.road;
  const blocked = await update(slower, at, { kind: 'block', road: block });
  const clear = await update(blocked, at, { kind: 'traffic', level: 'Clear' });
  assert.deepEqual(clear.disruptions, [{ kind: 'block', road: block }]);
  near(sampleAt(clear, at).liters, snapshot.frame.liters);
  near(sampleAt(clear, at).speed, trip.speed);
  near(sampleAt(clear, at).efficiency, snapshot.frame.efficiency);
});
