import { meters, type EdgeCost, type Point, type Route, type RouteMode } from '../shared.ts';
import type { TravelChange } from './incidents.ts';
import { conditions, traffic, drivingSpeed, mileage, totalLoad, roundKg } from './manifest.ts';
import { pendingRound, type RetryRound } from './rounds.ts';
import type { Attempt } from './attempts.ts';
import type { Trip } from './utils.ts';

export const rates = [1, 10, 30, 60, 120] as const;
export type Rate = (typeof rates)[number];

interface Cargo {
  initial: number;
}
interface FuelSegment {
  start: number;
  liters: number;
  efficiency: number;
  weight: number;
  pace: number;
  trafficLevel: keyof typeof traffic;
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
  cargo: Cargo = { initial: totalLoad(trip.stops) },
  attempts: Attempt[] = [],
  returnWait = 0,
  rounds: RetryRound[] = [],
  incidents: TravelChange[] = [],
  blockedFrom = Infinity,
) {
  const ids: number[] = [];
  const path: Point[] = [];
  const offsets: number[] = [],
    weights: number[] = [];
  let distance = 0,
    weight = 0,
    delivered = 0,
    stopped = 0;
  const fuel: FuelSegment[] = [];
  const speed = drivingSpeed(trip);
  let liters = 0,
    unloaded = 0,
    onBoard = cargo.initial;

  let changed = 0;
  // Each update is anchored to a physical odometer reading. Split the speed
  // and fuel integrals there without inserting synthetic road vertices.
  function drive(end: number, edge: EdgeCost) {
    if (end <= distance) return;
    let pace = edge.meters ? edge.weight / edge.meters : 1;
    let factor = edge.fuelFactor ?? 1;
    const v = trip.vehicle;
    const update = incidents[changed - 1];
    const local =
      update?.currentEdge && distance < update.currentEdge.end - 1e-7
        ? update.currentEdge.level
        : (edge.localTraffic ?? 'Clear');
    const background = update?.traffic ?? v?.traffic ?? 'Clear';
    const trafficLevel = traffic[local].speed < traffic[background].speed ? local : background;
    if (update) {
      const base = traffic[v?.traffic ?? 'Clear'];
      const effective = traffic[trafficLevel];
      pace = base.speed / effective.speed;
      factor =
        ((conditions[update.condition] / conditions[v?.condition ?? 'Excellent']) *
          effective.efficiency) /
        base.efficiency;
    }
    const efficiency = mileage(trip, onBoard, factor);
    fuel.push({ start: distance, liters, efficiency, weight, pace, trafficLevel });
    weight += (end - distance) * pace;
    liters += (end - distance) / 1000 / efficiency;
    distance = end;
  }
  const secondsAtStop = () => (weight * 3.6) / speed + stopped;
  const clock = (raw: number) => holds.reduce((t, h) => t + (h.at < raw ? h.duration : 0), raw);
  const legs = route.legs.map((leg, i) => {
    const stop = route.order[i + 1];
    // Round review is stationary time, separate from customer handovers.
    const round = rounds.find((r) => r.from === i);
    stopped += round?.wait ?? 0;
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
      while (changed < incidents.length && incidents[changed].distance <= end) {
        drive(incidents[changed].distance, edge);
        changed++;
      }
      drive(end, edge);
      const id = leg.path[j + 1];
      ids.push(id);
      path.push(points[id]);
      offsets.push(distance);
      weights.push(weight);
    }
    const rawArrival = secondsAtStop();
    const unloadedBefore = unloaded;
    const deliveredBefore = delivered;
    const stoppedBefore = stopped;
    const visit = attempts[i];
    if (i < blockedFrom) stopped += stop ? (visit?.wait ?? trip.service * 60) : returnWait;
    if (i < blockedFrom && stop && (!visit || visit.outcome === 'delivered')) {
      delivered++;
      const parcel = trip.stops[stop]?.weight_kg ?? 0;
      unloaded = roundKg(unloaded + parcel);
      onBoard = roundKg(onBoard - parcel);
    }
    const rawDeparture = secondsAtStop();
    return {
      stop,
      liters,
      unloadedBefore,
      deliveredBefore,
      stoppedBefore,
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
  const packages = [...new Set(route.order.filter(Boolean))];
  if (!trip.vehicle) liters = route.meters / 1000 / trip.efficiency;
  return {
    path,
    ids,
    offsets,
    weights,
    legs,
    packages,
    drops: packages.length,
    attempts,
    rounds,
    returnWait,
    blockedFrom,
    incidents,
    delivered,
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
  return {
    point,
    angle,
    vertex: lo,
    ratio,
    distance: offsets[lo] + (offsets[hi] - offsets[lo]) * ratio,
  };
}

// During a handover, the stop index is authoritative. Time alone cannot
// distinguish two parcels at the same address with zero service duration.
export function sample(timeline: Timeline, time: number, pendingIndex?: number) {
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
  const index =
    pendingIndex ?? (elapsed >= seconds ? -1 : legs.findIndex((leg) => leg.rawDeparture > raw));
  const leg = index < 0 ? undefined : legs[index];
  const delivered = leg?.deliveredBefore ?? timeline.delivered;
  const serving = !!leg && elapsed >= leg.arrival;
  const weight = !leg
    ? Infinity
    : serving
      ? timeline.weights[leg.end]
      : (Math.max(0, raw - leg.stoppedBefore) * timeline.speed) / 3.6;
  let lo = 0,
    hi = timeline.fuel.length;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (timeline.fuel[mid].weight <= weight + 1e-9) lo = mid;
    else hi = mid;
  }
  const segment = timeline.fuel[lo];
  const distance = !leg
    ? timeline.distance
    : serving || !segment
      ? leg.distance
      : Math.min(leg.distance, segment.start + Math.max(0, weight - segment.weight) / segment.pace);
  const position = timeline.path.length ? locate(timeline, distance) : null;
  const load =
    !leg && trip.loop
      ? 0
      : roundKg(timeline.cargo.initial - (leg?.unloadedBefore ?? timeline.unloaded));
  const liters = !leg
    ? timeline.liters
    : !trip.vehicle || !segment
      ? distance / 1000 / trip.efficiency
      : segment.liters + (distance - segment.start) / 1000 / segment.efficiency;
  const latest =
    leg && !serving ? undefined : timeline.incidents.findLast((e) => e.at <= elapsed + 1e-6);
  const vehicle =
    latest && trip.vehicle
      ? { ...trip.vehicle, condition: latest.condition, traffic: latest.traffic }
      : trip.vehicle;
  const efficiency =
    leg && !serving && segment ? segment.efficiency : mileage({ ...trip, vehicle }, load);
  return {
    elapsed,
    visited: leg ? index : legs.length,
    load,
    efficiency,
    trafficLevel: leg && !serving && segment ? segment.trafficLevel : (vehicle?.traffic ?? 'Clear'),
    speed: serving || !leg || repair ? 0 : timeline.speed / (segment?.pace ?? 1),
    raw,
    repair,
    delivered,
    distance,
    liters,
    cost: liters * trip.price,
    leg,
    serving,
    progress: seconds ? elapsed / seconds : leg ? delivered / Math.max(1, drops) : 1,
    position,
  };
}
export type Frame = ReturnType<typeof sample>;

export interface Player {
  mode: RouteMode;
  phase: 'ready' | 'playing' | 'paused' | 'waiting' | 'round' | 'finished';
  visited: number;
  arrivedAt?: number;
  batchId?: string;
  incidentCount?: number;
  auto: boolean;
  rate: Rate;
  elapsed: number;
  finished: Partial<Record<RouteMode, boolean>>;
}
export const initialPlayer: Player = {
  mode: 'optimized',
  phase: 'ready',
  visited: 0,
  arrivedAt: undefined,
  auto: false,
  rate: 30,
  elapsed: 0,
  finished: {},
};

export function play(state: Player, mode: RouteMode, auto = false): Player {
  return {
    ...state,
    mode,
    batchId: undefined,
    visited: 0,
    arrivedAt: undefined,
    auto,
    elapsed: 0,
    phase: 'playing',
    finished:
      auto || (state.finished.original && state.finished.optimized)
        ? {}
        : { ...state.finished, [mode]: false },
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

// Auto Compare is an unattended benchmark. Every other run stops at the
// first outstanding handover, even if the next animation frame arrives late.
export function advanceRoute(
  state: Player,
  dt: number,
  timeline: Timeline,
  now = Date.now(),
): Player {
  if (state.phase !== 'playing') return state;
  const review = pendingRound(timeline.rounds);
  if (review && review.from === state.visited) {
    return {
      ...state,
      phase: 'round',
      arrivedAt: review.readyAt,
      elapsed: review.split?.elapsed ?? timeline.legs[state.visited - 1].departure,
    };
  }
  if (state.visited >= timeline.blockedFrom) return { ...state, phase: 'paused' };
  const leg = timeline.legs[state.visited];
  if (
    !state.auto &&
    leg &&
    (leg.stop ||
      state.batchId ||
      (timeline.trip.loop && timeline.attempts.some((a) => a.outcome === 'failed')))
  ) {
    const elapsed = state.elapsed + Math.max(0, dt) * state.rate;
    if (elapsed >= leg.arrival)
      return { ...state, elapsed: leg.arrival, phase: 'waiting', arrivedAt: now };
    return { ...state, elapsed };
  }
  return advance(state, dt, timeline.seconds);
}

// Playback speed applies only on the road. A wall-clock anchor survives a
// hidden tab or refresh, and leaves the road position and fuel unchanged.
export function waitingSeconds(player: Player, now = Date.now()) {
  return (player.phase === 'waiting' || player.phase === 'round') && player.arrivedAt !== undefined
    ? Math.max(0, (now - player.arrivedAt) / 1000)
    : 0;
}
export function playbackFrame(timeline: Timeline, state: Player, now = Date.now()) {
  const pending = state.auto || state.phase === 'finished' ? undefined : state.visited;
  const frame = sample(timeline, state.elapsed, pending);
  frame.elapsed += waitingSeconds(state, now);
  return frame;
}

export function confirmPreview(state: Player, timeline: Timeline): Player {
  if (state.batchId || state.phase !== 'waiting') return state;
  const visited = state.visited + 1;
  const elapsed = timeline.legs[state.visited].departure;
  return advanceRoute(
    { ...state, visited, elapsed, arrivedAt: undefined, phase: 'playing' },
    0,
    timeline,
  );
}

export type RunCheckpoint = Pick<
  Player,
  'visited' | 'elapsed' | 'rate' | 'phase' | 'arrivedAt' | 'incidentCount'
>;
export function deliveryPlayer(
  timeline: Timeline,
  batchId: string,
  visited: number,
  returned: boolean,
  rate: Rate,
  saved?: RunCheckpoint,
): Player {
  const finished = returned || visited === timeline.legs.length;
  const round = timeline.rounds.find((r) => r.from === visited);
  const start =
    (round?.split?.elapsed ?? timeline.legs[visited - 1]?.departure ?? 0) + (round?.wait ?? 0);
  const resume =
    saved?.phase !== 'round' && saved?.visited === visited && Number.isFinite(saved.elapsed);
  const player: Player = {
    ...initialPlayer,
    batchId,
    visited,
    rate: saved?.visited === visited && rates.includes(saved.rate) ? saved.rate : rate,
    elapsed: finished
      ? timeline.seconds
      : resume && saved.phase === 'waiting'
        ? timeline.legs[visited].arrival
        : resume
          ? Math.max(start, saved.elapsed)
          : start,
    phase: finished ? 'finished' : 'playing',
  };
  const current = advanceRoute(player, 0, timeline);
  if (current.phase === 'playing' && resume && saved.phase === 'paused') current.phase = 'paused';
  if (
    current.phase === 'waiting' &&
    resume &&
    saved.phase === 'waiting' &&
    Number.isFinite(saved.arrivedAt)
  )
    current.arrivedAt = saved.arrivedAt;
  return current;
}

// Round boundaries are cumulative odometer readings, so earlier fuel costs
// are never repriced using a later, lighter vehicle load.
export function roundBreakdown(t: Timeline) {
  const boundaries = t.rounds.map((r) => {
    const leg = t.legs[r.from - 1];
    return r.split ?? { elapsed: leg.departure, distance: leg.distance, liters: leg.liters };
  });
  const totals = [
    { elapsed: 0, distance: 0, liters: 0 },
    ...boundaries,
    { elapsed: t.seconds, distance: t.distance, liters: t.liters },
  ];
  return [0, ...t.rounds.map((r) => r.from)].map((from, i) => {
    const visits = t.attempts.slice(from, t.rounds[i]?.from);
    return {
      attempts: visits.length,
      delivered: visits.filter((v) => v.outcome === 'delivered').length,
      distance: totals[i + 1].distance - totals[i].distance,
      seconds: totals[i + 1].elapsed - totals[i].elapsed,
      liters: totals[i + 1].liters - totals[i].liters,
      plan: t.rounds[i - 1] as RetryRound | undefined,
    };
  });
}
