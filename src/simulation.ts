import { meters, type Point, type Route, type RouteMode } from '../shared.ts';
import type { Trip } from './utils.ts';

export const rates = [1, 10, 30, 60, 120] as const;
export type Rate = (typeof rates)[number];

export function totals(distance: number, drops: number, trip: Trip) {
  const liters = distance / 1000 / trip.efficiency;
  return {
    distance,
    seconds: (distance * 3.6) / trip.speed + drops * trip.service * 60,
    liters,
    cost: liters * trip.price,
  };
}

// Precompute the cumulative distance at each road vertex once. Scale each leg
// to its solver length to account for the backend's rounded edge weights.
export function makeTimeline(route: Route, points: Point[], trip: Trip) {
  const path: Point[] = [];
  const offsets: number[] = [];
  let distance = 0,
    drops = 0;
  const legs = route.legs.map((leg, i) => {
    const stop = route.order[i + 1];
    const start = distance;
    const begin = Math.max(0, path.length - 1);
    let length = 0;
    for (const id of leg.path) {
      const p = points[id];
      const last = path.at(-1);
      if (last === p) continue;
      if (last) length += meters(last, p);
      path.push(p);
      offsets.push(length);
    }
    distance += leg.meters;
    if (length) {
      for (let j = begin + 1; j < path.length; j++)
        offsets[j] = start + (offsets[j] / length) * leg.meters;
    }
    const arrival = totals(distance, drops, trip).seconds;
    if (stop !== 0) drops++;
    return { stop, distance, arrival, departure: totals(distance, drops, trip).seconds };
  });
  return { path, offsets, legs, drops, trip, ...totals(route.meters, drops, trip) };
}
export type Timeline = ReturnType<typeof makeTimeline>;

function locate({ path, offsets }: Timeline, distance: number) {
  let lo = 0,
    hi = path.length - 1;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (offsets[mid] <= distance) lo = mid;
    else hi = mid;
  }
  const a = path[lo],
    b = path[hi];
  const length = offsets[hi] - offsets[lo];
  const ratio = length ? Math.min(1, Math.max(0, (distance - offsets[lo]) / length)) : 0;
  const dy = b[0] - a[0],
    dx = b[1] - a[1];
  const point: Point = [a[0] + dy * ratio, a[1] + dx * ratio];
  const angle = (Math.atan2(dx * Math.cos((a[0] * Math.PI) / 180), dy) * 180) / Math.PI;
  return { point, angle, vertex: lo };
}

// A frame is a pure function of simulated time, even when frames are skipped.
// The service interval counts toward the clock but never adds mileage.
export function sample(timeline: Timeline, time: number) {
  const { legs, trip, drops, seconds } = timeline;
  const elapsed = Math.min(seconds, Math.max(0, time));
  const index = elapsed >= seconds ? -1 : legs.findIndex((leg) => leg.departure > elapsed);
  const leg = index < 0 ? undefined : legs[index];
  const delivered = leg ? Math.min(index, drops) : drops;
  const serving = !!leg && elapsed >= leg.arrival;
  const distance = !leg
    ? timeline.distance
    : serving
      ? leg.distance
      : Math.min(
          leg.distance,
          (Math.max(0, elapsed - delivered * trip.service * 60) * trip.speed) / 3.6,
        );
  const liters = distance / 1000 / trip.efficiency;
  return {
    elapsed,
    delivered,
    distance,
    liters,
    cost: liters * trip.price,
    leg,
    serving,
    progress: seconds ? elapsed / seconds : 1,
    position: timeline.path.length ? locate(timeline, distance) : null,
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
