import { meters, type EdgeCost, type Point, type Route, type RouteMode } from '../shared.ts';
import { drivingSpeed, mileage, totalLoad, roundKg } from './manifest.ts';
import type { Trip } from './utils.ts';

export const rates = [1, 10, 30, 60, 120] as const;
export type Rate = (typeof rates)[number];

interface Cargo {
  initial: number;
  pickups: { distance: number; raw: number; kg: number }[];
}
interface FuelSegment {
  start: number;
  liters: number;
  efficiency: number;
}

// Repairs advance the trip clock without advancing the driving/service clock.
export interface Hold {
  at: number;
  duration: number;
}

export function makeTimeline(
  route: Route,
  points: Point[],
  trip: Trip,
  holds: Hold[] = [],
  cargo: Cargo = { initial: totalLoad(trip.stops), pickups: [] },
) {
  const ids: number[] = [];
  const path: Point[] = [];
  const offsets: number[] = [],
    weights: number[] = [];
  let distance = 0,
    weight = 0,
    drops = 0;
  const fuel: FuelSegment[] = [];
  const speed = drivingSpeed(trip);
  let liters = 0,
    unloaded = 0,
    pickup = 0,
    onBoard = cargo.initial;
  // Split an edge at each pickup so a new package never changes fuel already spent.
  function drive(end: number, factor = 1) {
    if (end <= distance) return;
    const efficiency = mileage(trip, onBoard, factor);
    fuel.push({ start: distance, liters, efficiency });
    liters += (end - distance) / 1000 / efficiency;
    distance = end;
  }
  const secondsAtStop = () => (weight * 3.6) / speed + drops * trip.service * 60;
  const clock = (raw: number) => holds.reduce((t, h) => t + (h.at < raw ? h.duration : 0), raw);
  const legs = route.legs.map((leg, i) => {
    const stop = route.order[i + 1];
    const begin = Math.max(0, path.length - 1);
    const costs = leg.costs ?? baseCosts(leg, points);
    if (!path.length) {
      ids.push(leg.path[0]);
      path.push(points[leg.path[0]]);
      offsets.push(0);
      weights.push(0);
    }
    for (const [j, edge] of costs.entries()) {
      const end = distance + edge.meters;
      const factor = edge.fuelFactor;
      while (pickup < cargo.pickups.length && cargo.pickups[pickup].distance <= end) {
        const item = cargo.pickups[pickup++];
        drive(item.distance, factor);
        onBoard = roundKg(onBoard + item.kg);
      }
      drive(end, factor);
      weight += edge.weight;
      const id = leg.path[j + 1];
      ids.push(id);
      path.push(points[id]);
      offsets.push(distance);
      weights.push(weight);
    }
    const rawArrival = secondsAtStop();
    const unloadedBefore = unloaded;
    if (stop !== 0) {
      drops++;
      const parcel = trip.stops[stop]?.weight_kg ?? 0;
      unloaded = roundKg(unloaded + parcel);
      onBoard = roundKg(onBoard - parcel);
    }
    const rawDeparture = secondsAtStop();
    return {
      stop,
      unloadedBefore,
      distance,
      begin,
      end: path.length - 1,
      costs,
      rawArrival,
      rawDeparture,
      arrival: clock(rawArrival),
      departure: clock(rawDeparture),
    };
  });
  const seconds = clock(secondsAtStop());
  if (!trip.vehicle) liters = route.meters / 1000 / trip.efficiency;
  return {
    path,
    ids,
    offsets,
    weights,
    legs,
    drops,
    trip,
    holds,
    cargo,
    unloaded,
    speed,
    fuel,
    distance: route.meters,
    liters,
    cost: liters * trip.price,
    seconds,
  };
}
function baseCosts(leg: Route['legs'][number], points: Point[]): EdgeCost[] {
  const lengths = leg.path.slice(1).map((id, j) => meters(points[leg.path[j]], points[id]));
  const length = lengths.reduce((a, b) => a + b, 0);
  let left = leg.meters;
  return lengths.map((n, i) => {
    const value = i === lengths.length - 1 ? left : length ? (n / length) * leg.meters : 0;
    left -= value;
    return { meters: value, weight: value };
  });
}
export type Timeline = ReturnType<typeof makeTimeline>;

function locate({ path, offsets, weights }: Timeline, weight: number) {
  let lo = 0,
    hi = path.length - 1;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (weights[mid] <= weight) lo = mid;
    else hi = mid;
  }
  const a = path[lo],
    b = path[hi];
  const length = weights[hi] - weights[lo];
  const ratio = length ? Math.min(1, Math.max(0, (weight - weights[lo]) / length)) : 0;
  const dy = b[0] - a[0],
    dx = b[1] - a[1];
  const point: Point = [a[0] + dy * ratio, a[1] + dx * ratio];
  const angle = (Math.atan2(dx * Math.cos((a[0] * Math.PI) / 180), dy) * 180) / Math.PI;
  return {
    point,
    angle,
    vertex: lo,
    ratio,
    distance: offsets[lo] + (offsets[hi] - offsets[lo]) * ratio,
  };
}

export function sample(timeline: Timeline, time: number) {
  const { legs, trip, drops, seconds } = timeline;
  const elapsed = Math.min(seconds, Math.max(0, time));
  let raw = elapsed,
    repair = 0;
  for (const hold of timeline.holds) {
    if (raw < hold.at) break;
    if (raw < hold.at + hold.duration) {
      repair = hold.duration - (raw - hold.at);
      raw = hold.at;
      break;
    }
    raw -= hold.duration;
  }
  const index = elapsed >= seconds ? -1 : legs.findIndex((leg) => leg.rawDeparture > raw);
  const leg = index < 0 ? undefined : legs[index];
  const delivered = leg ? Math.min(index, drops) : drops;
  const serving = !!leg && raw >= leg.rawArrival;
  const weight = !leg
    ? Infinity
    : serving
      ? timeline.weights[leg.end]
      : (Math.max(0, raw - delivered * trip.service * 60) * timeline.speed) / 3.6;
  const position = timeline.path.length ? locate(timeline, weight) : null;
  const distance = !leg
    ? timeline.distance
    : serving
      ? leg.distance
      : Math.min(leg.distance, position?.distance ?? 0);
  const picked = timeline.cargo.pickups.reduce((sum, p) => sum + (p.raw <= raw ? p.kg : 0), 0);
  const load =
    !leg && trip.loop
      ? 0
      : roundKg(timeline.cargo.initial + picked - (leg?.unloadedBefore ?? timeline.unloaded));
  let lo = 0,
    hi = timeline.fuel.length;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (timeline.fuel[mid].start <= distance) lo = mid;
    else hi = mid;
  }
  const segment = timeline.fuel[lo];
  const liters = !leg
    ? timeline.liters
    : !trip.vehicle || !segment
      ? distance / 1000 / trip.efficiency
      : segment.liters + (distance - segment.start) / 1000 / segment.efficiency;
  const efficiency = leg && !serving && segment ? segment.efficiency : mileage(trip, load);
  return {
    elapsed,
    load,
    efficiency,
    raw,
    repair,
    delivered,
    distance,
    liters,
    cost: liters * trip.price,
    leg,
    serving,
    progress: seconds ? elapsed / seconds : 1,
    position,
  };
}
export type Frame = ReturnType<typeof sample>;

export interface Player {
  mode: RouteMode;
  phase: 'ready' | 'playing' | 'paused' | 'finished';
  auto: boolean;
  rate: Rate;
  elapsed: number;
  finished: Partial<Record<RouteMode, boolean>>;
}
export const initialPlayer: Player = {
  mode: 'optimized',
  phase: 'ready',
  auto: false,
  rate: 30,
  elapsed: 0,
  finished: {},
};

export function play(state: Player, mode: RouteMode, auto = false): Player {
  return {
    ...state,
    mode,
    auto,
    elapsed: 0,
    phase: 'playing',
    finished: auto ? {} : { ...state.finished, [mode]: false },
  };
}
export function advance(state: Player, realSeconds: number, duration: number): Player {
  if (state.phase !== 'playing') return state;
  const elapsed = state.elapsed + Math.max(0, realSeconds) * state.rate;
  if (elapsed < duration) return { ...state, elapsed };
  const finished = { ...state.finished, [state.mode]: true };
  if (state.auto && state.mode === 'original') {
    return { ...state, finished, mode: 'optimized', elapsed: 0 };
  }
  return { ...state, elapsed: duration, phase: 'finished', finished, auto: false };
}
