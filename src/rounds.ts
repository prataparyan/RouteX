import type { Disruption, Route, RouteRequest, RouteResult } from '../shared.ts';
import type { Attempt } from './attempts.ts';
import { drivingSpeed } from './manifest.ts';
import type { Trip } from './utils.ts';

export interface RetryRound {
  // Count of recorded visits when this route was planned.
  from: number;
  count: number;
  exact: boolean;
  fifoMeters: number;
  meters: number;
  fifoSeconds: number;
  seconds: number;
  avoidImmediate: boolean;
  readyAt: number;
  // Undefined until the rider starts this round.
  wait?: number;
  // Cancelling the final first-pass customer can end a round mid-edge.
  split?: { elapsed: number; distance: number; liters: number };
}

export function pendingRound(rounds: RetryRound[]) {
  const round = rounds.at(-1);
  return round && round.wait === undefined ? round : undefined;
}

export function startRound(rounds: RetryRound[], now = Date.now()) {
  const round = pendingRound(rounds);
  if (!round) throw Error('No reattempt round is ready.');
  return [...rounds.slice(0, -1), { ...round, wait: Math.max(0, (now - round.readyAt) / 1000) }];
}

// The suffix is a FIFO forecast until all visits in this pass have outcomes.
// A package from an earlier round may still need its first visit in this one.
export function roundComplete(order: number[], attempts: Attempt[], rounds: RetryRound[]) {
  const rest = order.slice(attempts.length);
  if (!rest.length) return false;
  const deferred = new Set(
    attempts
      .slice(rounds.at(-1)?.from ?? 0)
      .filter((a) => a.outcome === 'retry')
      .map((a) => a.stop),
  );
  return rest.every((id) => deferred.has(id));
}

export async function planRound(
  trip: Trip,
  fifo: number[],
  from: number,
  origin: number,
  last: number | undefined,
  solve: (request: RouteRequest) => Promise<RouteResult>,
  disruptions: Disruption[] = [],
) {
  const readyAt = Date.now();
  // The solver's order indexes this request, not the full manifest. Keep
  // parcel identities even when names or snapped road vertices coincide.
  const ids = [0, ...fifo];
  const avoidFirst = last && fifo.length > 1 ? ids.indexOf(last) : 0;
  const result = await solve({
    stops: ids.map((id) => trip.stops[id]),
    loop: trip.loop,
    dispatch: {
      origin,
      priority: 0,
      disruptions,
      background: trip.vehicle?.traffic,
      ...(avoidFirst > 0 ? { avoidFirst } : {}),
    },
  });
  const duration = (route: Route) =>
    (route.legs.reduce((s, l) => s + (l.costs?.reduce((v, c) => v + c.weight, 0) ?? l.meters), 0) *
      3.6) /
    drivingSpeed(trip);
  const { original, optimized } = result;
  const round: RetryRound = {
    from,
    count: fifo.length,
    readyAt,
    exact: result.exact,
    avoidImmediate: avoidFirst > 0,
    fifoMeters: original.meters,
    meters: optimized.meters,
    fifoSeconds: duration(original),
    seconds: duration(optimized),
  };
  const order = optimized.order.filter(Boolean).map((i) => ids[i]);
  return { round, order, legs: optimized.legs };
}
