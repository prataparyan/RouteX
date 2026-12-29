import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Papa from 'papaparse';
import { plan } from '../network.ts';
import type { Stop, StreetData, RouteMode } from '../shared.ts';
import {
  dispatch,
  pending,
  upcomingRoads,
  trafficRoads,
  type Snapshot,
  type Scenario,
  type Incident,
} from '../src/dispatch.ts';
import { sample, makeTimeline } from '../src/simulation.ts';

const geo: StreetData = JSON.parse(readFileSync('public/streets.json', 'utf8'));
const stops = Papa.parse<Stop>(readFileSync('public/stops.csv', 'utf8'), {
  header: true,
  dynamicTyping: true,
  skipEmptyLines: true,
}).data;
const trip = {
  stops,
  loop: true,
  speed: 22,
  service: 3,
  efficiency: 14,
  price: 102,
  start: '09:00',
};
async function begin(time = 1100, mode: RouteMode = 'optimized', data = trip): Promise<Snapshot> {
  const result = await plan({ stops: data.stops, loop: data.loop });
  const route = result[mode];
  const timeline = makeTimeline(route, geo.points, data);
  return { timeline, route, frame: sample(timeline, time), geo, result };
}
function after(scenario: Scenario, time: number): Snapshot {
  return {
    scenario,
    geo,
    timeline: scenario.timeline,
    result: scenario.result,
    route: scenario.result.optimized,
    frame: sample(scenario.timeline, time),
  };
}
async function change(s: Snapshot, event: Incident) {
  const result = await dispatch(s, event, plan);
  const next = after(result, s.frame.elapsed);
  assert.equal(next.frame.elapsed, s.frame.elapsed);
  assert.equal(next.frame.delivered, s.frame.delivered);
  assert.ok(Math.abs(next.frame.distance - s.frame.distance) < 0.00001);
  assert.deepEqual(next.frame.position?.point, s.frame.position?.point);
  assert.deepEqual(
    next.route.legs.slice(0, s.frame.delivered),
    s.route.legs.slice(0, s.frame.delivered),
  );
  return next;
}
test('priority after three drops preserves the van and shortens the existing customer ETA', async () => {
  const s = await begin();
  assert.equal(s.frame.delivered, 3);
  const target = pending(s).at(-1)!;
  const next = await change(s, { kind: 'priority', stop: target.stop });
  const list = pending(next);
  assert.equal(list[0].stop, target.stop);
  assert.ok(list[0].eta < target.eta);
  assert.equal(next.timeline.drops, 8);
  assert.equal(next.timeline.ids.at(-1), s.result.snapped[0].node);
  assert.equal(next.timeline.legs.at(-1)?.stop, 0);
  assert.equal(next.scenario!.changes[0].previousETA, target.eta);
});
test('a handover finishes before an existing priority stop, even across a repair', async () => {
  const s = await begin(200);
  assert.ok(s.frame.serving);
  const target = pending(s).at(-1)!.stop;
  const next = await change(s, { kind: 'priority', stop: target });
  assert.equal(next.timeline.drops, 8);
  assert.equal(next.frame.leg!.departure, s.frame.leg!.departure);
  assert.equal(pending(next)[0].stop, target);
  const broken = await change(next, { kind: 'repair', minutes: 10 });
  const held = sample(broken.timeline, 600);
  assert.equal(held.repair, 200);
  assert.equal(held.delivered, 0);
  assert.equal(held.distance, s.frame.distance);
  assert.equal(held.cost, s.frame.cost);
  assert.equal(held.leg!.departure, next.frame.leg!.departure + 600);
  assert.equal(sample(broken.timeline, s.frame.leg!.departure + 601).delivered, 1);
});
test('stacked urgent requests and cancellations operate on identity and keep the saved order', async () => {
  const duplicate = { ...stops[4] };
  const s = await begin(80, 'original', { ...trip, stops: [...stops.slice(0, -1), duplicate] });
  const customer = pending(s)[3].stop;
  const a = await change(s, { kind: 'priority', stop: customer });

  const b = await change(a, { kind: 'priority', stop: duplicate });
  assert.equal(pending(b)[0].stop, duplicate);
  assert.equal(pending(b)[1].stop, customer);
  const c = await change(b, { kind: 'cancel', stop: duplicate });
  assert.equal(pending(c)[0].stop, customer);
  assert.equal(c.timeline.drops, 7);
  assert.equal(c.scenario?.changes.length, 3);
  assert.deepEqual(s.route.order, [0, 1, 2, 3, 4, 5, 6, 7, 8, 0]);
});
test('closure removes both directions on the remaining trip, including later replans', async () => {
  const s = await begin();
  const road = upcomingRoads(s)[0].road;
  const blocked = await change(s, { kind: 'block', road });
  const again = await change(blocked, { kind: 'priority', stop: pending(blocked)[2].stop });
  const ids = geo.roads[road][1];
  for (const run of [blocked, again]) {
    const rest = run.timeline.ids.slice(s.frame.position!.vertex + 1);
    for (let i = 1; i < rest.length; i++) {
      for (let j = 1; j < ids.length; j++)
        assert.ok(
          !(
            (rest[i - 1] === ids[j - 1] && rest[i] === ids[j]) ||
            (rest[i - 1] === ids[j] && rest[i] === ids[j - 1])
          ),
        );
    }
  }
});
test('traffic changes edge traversal time independently of distance and fuel', async () => {
  const data = { ...trip, loop: false, stops: stops.slice(0, 2) };
  const s = await begin(3, 'optimized', data);
  const road = upcomingRoads(s).at(-1)!.road;
  const next = await change(s, { kind: 'traffic', road });
  assert.ok(next.timeline.seconds > s.timeline.seconds);
  const end = sample(next.timeline, Infinity);
  assert.equal(end.liters, next.timeline.distance / 1000 / trip.efficiency);
  const leg = { path: [0, 1], meters: 100, costs: [{ meters: 100, weight: 400 }] };
  const t = makeTimeline({ order: [0, 1], legs: [leg], meters: 100 }, geo.points, {
    ...data,
    speed: 36,
  });
  assert.equal(sample(t, 20).distance, 50);
  assert.equal(sample(t, 20).liters, 0.05 / trip.efficiency);
});
test('cancelling the last delivery returns to the original depot only for a round trip', async () => {
  for (const loop of [false, true]) {
    const s = await begin(30, 'optimized', { ...trip, loop, stops: stops.slice(0, 2) });
    const next = await change(s, { kind: 'cancel', stop: stops[1] });
    assert.equal(next.timeline.drops, 0);
    assert.equal(
      next.timeline.ids.at(-1),
      loop ? s.timeline.ids[0] : s.timeline.ids[s.frame.position!.vertex + 1],
    );
    assert.equal(sample(next.timeline, Infinity).delivered, 0);
  }
});
test('unreachable destinations and invalid events do not mutate the previous plan', async () => {
  const s = await begin();
  const target = s.result.snapped[1].node;
  const cuts = geo.roads.flatMap(([, ids], road) =>
    ids.includes(target) ? [{ road, kind: 'block' }] : [],
  );
  const send = (disruptions: unknown[]) =>
    plan({ stops, loop: true, dispatch: { origin: s.timeline.ids[0], priority: 0, disruptions } });
  await assert.rejects(send(cuts), /unreachable/);
  await assert.rejects(send([{ road: -1, kind: 'block' }]), { status: 400 });
  await assert.rejects(
    dispatch(s, { kind: 'cancel', stop: stops[s.route.order[1]] }, plan),
    /pending/,
  );
  assert.deepEqual((await plan(trip)).optimized, s.route);
});
test('an accepted manifest rejects new parcels and priority requests on the return leg', async () => {
  const s = await begin((await begin()).timeline.legs.at(-2)!.departure + 10);
  assert.equal(pending(s).length, 0);
  await assert.rejects(dispatch(s, { kind: 'priority', stop: stops[2] }, plan), /pending/);
  await assert.rejects(
    dispatch(s, { kind: 'new', stop: { ...stops[2] } } as unknown as Incident, plan),
    /already in the batch/,
  );
});
test('the heuristic respects a priority prefix at fleet-sized input and the drop limit', async () => {
  const large = {
    ...trip,
    stops: [
      stops[0],
      ...Array.from({ length: 50 }, (_, i) => ({ ...stops[1 + (i % 8)], name: 'Stop ' + i })),
    ],
  };
  const s = await begin(10, 'original', large);
  const next = await change(s, { kind: 'priority', stop: large.stops[50] });
  assert.equal(next.result.exact, false);
  assert.equal(pending(next)[0].stop, large.stops[50]);
  assert.equal(new Set(next.route.order).size, 51);
  await assert.rejects(
    dispatch(next, { kind: 'priority', stop: { ...stops[5] } }, plan),
    /pending/,
  );
});

test('a mid-trip priority change keeps earlier attempts and the entire retry queue in order', async () => {
  const s = await begin(0, 'original');
  const order = [1, 2, 3, 4, 5, 6, 7, 8, 1, 2];
  const tail = await plan({ loop: false, stops: [stops[8], stops[1], stops[2], stops[0]] });
  const legs = [...s.route.legs.slice(0, -1), ...tail.original.legs];
  const route = { legs, order: [0, ...order, 0], meters: legs.reduce((n, l) => n + l.meters, 0) };
  const timeline = makeTimeline(route, geo.points, trip, [], undefined, [
    { stop: 1, outcome: 'retry', wait: 7 },
    { stop: 2, outcome: 'retry', wait: 15 },
  ]);
  const frame = sample(timeline, timeline.legs[1].departure + 3);
  assert.equal(frame.delivered, 0);
  assert.equal(frame.visited, 2);
  const next = await change({ ...s, route, timeline, frame }, { kind: 'priority', stop: stops[7] });
  assert.deepEqual(next.timeline.attempts, timeline.attempts);
  assert.equal(next.timeline.drops, 8);
  assert.equal(next.timeline.trip.stops[next.frame.leg!.stop], stops[7]);
  assert.deepEqual(
    next.route.order.slice(-3).map((i) => next.timeline.trip.stops[i]),
    [stops[1], stops[2], stops[0]],
  );
  assert.deepEqual(next.route.legs.slice(0, 2), legs.slice(0, 2));
});

test('a road bypassed by a detour stays selectable for traffic updates', async () => {
  const initial = await begin(12);
  const bypassed = upcomingRoads(initial)[1];
  const snapshot = await change(initial, { kind: 'traffic', level: 'Severe', road: bypassed.road });
  assert.ok(!upcomingRoads(snapshot).some((r) => r.road === bypassed.road));
  assert.equal(trafficRoads(snapshot)[0].road, bypassed.road);
  const cleared = await change(snapshot, { kind: 'traffic', road: bypassed.road, level: 'Clear' });
  assert.deepEqual(cleared.scenario!.disruptions, []);
});
