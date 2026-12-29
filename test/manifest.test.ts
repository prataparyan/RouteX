import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Papa from 'papaparse';
import { plan } from '../network.ts';
import type { Route, StreetData } from '../shared.ts';
import { parseCSV, type Trip } from '../src/utils.ts';
import {
  assign,
  capacityError,
  complete,
  confirmStop,
  drivingSpeed,
  mileage,
  missingWeights,
  presets,
  remainingLoad,
  startDelivery,
  toStops,
  totalLoad,
} from '../src/manifest.ts';
import { makeTimeline, sample } from '../src/simulation.ts';
import { dispatch, pending, upcomingRoads, type Snapshot } from '../src/dispatch.ts';

const geo: StreetData = JSON.parse(readFileSync('public/streets.json', 'utf8'));
const stops = toStops(
  Papa.parse<{ name: string; lat: string; lng: string; weight_kg: string }>(
    readFileSync('public/stops.csv', 'utf8'),
    { header: true, skipEmptyLines: true },
  ).data,
);
const trip: Trip = {
  stops,
  vehicle: { ...presets[4], traffic: 'Clear', condition: 'Excellent' },
  speed: 22,
  service: 3,
  efficiency: 15,
  loop: true,
  price: 102,
  start: '09:00',
};
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, a + ' vs ' + b);
const read = async (text: string) => toStops(await parseCSV(new File([text], 'stops.csv'), 51));

test('CSV validates each package and distinguishes missing weights from zero', async () => {
  const header = 'name,lat,lng,weight_kg\nHub,12.97065,77.6326,0\n"Drop, A",12.97016,77.6465,';
  for (const invalid of ['-2', '', 'abc', '0', '0.0001', 'Infinity', '3kg'])
    await assert.rejects(read(header + invalid), /Row 3/);
  await assert.rejects(read(header.replace(',0\n', ',1\n') + '2'), /depot/);
  const a = await read(header + '0.125');
  assert.equal(a[1].name, 'Drop, A');
  assert.equal(totalLoad(a), 0.125);
  const legacy = await read('name,lat,lng\nHub,12.97065,77.6326\nA,12.97016,77.6465');
  assert.equal(missingWeights(legacy), 1);
  assert.throws(() => assign({ ...trip, stops: legacy }, 'A'), /weight/);
});

test('an assignment is a snapshot with its own vehicle check and protected handovers', async () => {
  const draft = structuredClone(trip);
  let job = assign(draft, ' Aryan ');
  draft.stops[1].weight_kg = 45;
  assert.equal(job.partner, 'Aryan');
  assert.equal(remainingLoad(job), 100);
  const order = (await plan(trip)).optimized.order;
  assert.throws(() => startDelivery(job, order), /vehicle/);
  assert.throws(
    () =>
      startDelivery(
        {
          ...job,
          trip: { ...trip, vehicle: { ...presets[1], traffic: 'Clear', condition: 'Good' } },
        },
        order,
      ),
    /50 kg over capacity/,
  );
  job = startDelivery({ ...job, trip }, order);
  const loads = [85, 70, 50, 30, 20, 10, 5, 0];
  assert.throws(() => confirmStop(job, order[2]));
  for (let i = 1; i <= 8; i++) {
    job = confirmStop(job, order[i]);
    assert.equal(remainingLoad(job), loads[i - 1]);
    assert.throws(() => confirmStop(job, order[i]));
  }
  assert.equal(complete(job), false);
  job = confirmStop(job, 0);
  assert.equal(complete(job), true);
  assert.throws(() => confirmStop(job, 0));
});

test('same-location deliveries have separate identities, with no return on a one-way trip', () => {
  const data = { ...trip, loop: false, stops: [stops[0], stops[1], { ...stops[1], weight_kg: 9 }] };
  let job = startDelivery({ ...assign(data, 'R'), trip: data }, [0, 2, 1]);
  job = confirmStop(job, 2);
  assert.equal(remainingLoad(job), 20);
  assert.ok(complete(confirmStop(job, 1)));
});
test('limits allow exact loads and suggest the smallest suitable replacement', () => {
  for (const v of presets) {
    assert.equal(capacityError(v.capacity, v), '');
    assert.match(capacityError(v.capacity + 0.001, v), /over capacity/);
  }
  assert.match(capacityError(100, presets[1]), /petrol car/);
  assert.equal(capacityError(1500, { name: 'Custom', capacity: null }), '');
});
test('traffic and condition combine with complete 5 kg steps for all presets', () => {
  for (const preset of presets) {
    const data = {
      ...trip,
      efficiency: preset.mileage,
      vehicle: { ...preset, condition: 'Average' as const, traffic: 'Heavy' as const },
    };
    const base = preset.mileage * 0.85 * 0.65;
    close(mileage(data, preset.threshold + 4.999), base);
    close(mileage(data, preset.threshold + 10), base * (1 - preset.loss / 100) ** 2);
    close(drivingSpeed(data), 8.8);
  }
});
test('only completed handovers reduce payload, each road uses the mileage at departure', () => {
  const data = {
    ...trip,
    stops: [stops[0], { ...stops[1], weight_kg: 100 }],
    speed: 36,
    service: 1,
  };
  const route: Route = {
    order: [0, 1, 0],
    meters: 2000,
    legs: [
      { meters: 1000, path: [0, 1] },
      { meters: 1000, path: [1, 0] },
    ],
  };
  const t = makeTimeline(route, geo.points, data);
  assert.equal(sample(t, 159.99).load, 100);
  assert.equal(sample(t, 160).load, 0);
  close(sample(t, 159).liters, 1 / (15 * 0.9875 ** 5));
  close(t.liters, 1 / (15 * 0.9875 ** 5) + 1 / 15);
  close(t.cost, t.liters * 102);
});
async function begin(): Promise<Snapshot> {
  const result = await plan(trip);
  const route = result.optimized;
  const timeline = makeTimeline(route, geo.points, trip);
  return { geo, result, route, timeline, frame: sample(timeline, 61) };
}
test('priority changes preserve cargo and do not reprice the driven prefix', async () => {
  const s = await begin();
  const stop = pending(s).at(-1)!.stop;
  const next = await dispatch(s, { kind: 'priority', stop }, plan);
  const f = sample(next.timeline, s.frame.elapsed);
  close(f.liters, s.frame.liters);
  assert.equal(f.load, s.frame.load);
  assert.equal(next.timeline.cargo.initial, s.timeline.cargo.initial);
});
test('cancelled cargo remains on the vehicle until the depot', async () => {
  const s = await begin();
  const stop = pending(s)[0].stop;
  const { timeline } = await dispatch(s, { kind: 'cancel', stop }, plan);
  const f = sample(timeline, s.frame.elapsed);
  close(f.liters, s.frame.liters);
  assert.equal(f.load, 100);
  assert.equal(sample(timeline, timeline.seconds - 0.1).load, stop.weight_kg);
  assert.equal(sample(timeline, timeline.seconds).load, 0);
});
test('local congestion uses the worse level only, with physical distances unchanged', async () => {
  const s = await begin();
  const road = upcomingRoads(s).at(-1)!.road;
  const result = await plan({
    stops,
    loop: true,
    dispatch: {
      origin: s.timeline.ids[0],
      priority: 0,
      background: 'Moderate',
      disruptions: [{ kind: 'traffic', road, level: 'Severe' }],
    },
  });
  const edges = result.optimized.legs.flatMap((l) => l.costs!);
  const slow = edges.find((e) => e.weight > e.meters);
  assert.ok(slow);
  close(slow.weight / slow.meters, 0.7 / 0.15);
  close(slow.fuelFactor!, 0.45 / 0.85);
});

test('preview congestion can fall from severe to moderate to clear on the same road', async () => {
  const initial = await begin();
  const time = initial.frame.elapsed;
  const road = upcomingRoads(initial)[0].road;
  const edit = async (s: Snapshot, level: 'Severe' | 'Moderate' | 'Clear'): Promise<Snapshot> => {
    const scenario = await dispatch(s, { kind: 'traffic', road, level }, plan);
    const { timeline, result } = scenario;
    const frame = sample(timeline, time);
    close(frame.distance, initial.frame.distance);
    close(frame.liters, initial.frame.liters);
    return { scenario, result, route: result.optimized, geo, timeline, frame };
  };
  const severe = await edit(initial, 'Severe');
  const eased = await edit(severe, 'Moderate');
  assert.deepEqual(eased.scenario!.disruptions, [{ kind: 'traffic', road, level: 'Moderate' }]);
  const cleared = await edit(eased, 'Clear');
  assert.deepEqual(cleared.scenario!.disruptions, []);
  assert.match(cleared.scenario!.changes[0].title, /Traffic cleared/);
  assert.equal(cleared.scenario!.changes.length, 3);
  const driving = sample(cleared.timeline, time + 1);
  close(driving.efficiency, mileage(trip, driving.load));
  close(driving.speed, trip.speed);
});

test('clearing a severe trip while driving restores full speed and load-adjusted mileage without repricing fuel', async () => {
  const s = await begin();
  const at = s.frame.elapsed;
  const severe = await dispatch(s, { kind: 'traffic', level: 'Severe' }, plan);
  const frame = sample(severe.timeline, at + 4);
  close(frame.speed, 0.15 * trip.speed);
  close(frame.efficiency, 0.45 * s.frame.efficiency);
  const restored = await dispatch(
    {
      geo,
      frame,
      scenario: severe,
      timeline: severe.timeline,
      result: severe.result,
      route: severe.result.optimized,
    },
    { kind: 'traffic', level: 'Clear' },
    plan,
  );
  const next = sample(restored.timeline, at + 4);
  close(next.liters, frame.liters);
  close(next.distance, frame.distance);
  close(next.speed, trip.speed);
  close(next.efficiency, s.frame.efficiency);
  close(sample(restored.timeline, at + 5).distance - frame.distance, trip.speed / 3.6);
  close(sample(restored.timeline, at + 3).speed, 0.15 * trip.speed);
});
