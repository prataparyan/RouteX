import type { Disruption, Route, RouteRequest, RouteResult } from '../shared.ts';
import type { Trip } from './utils.ts';

export const maxAttempts = 3;
export const reasons = [
  'Customer unavailable',
  'Customer refused delivery',
  'Incorrect address',
  'Customer unreachable',
  'Payment failed',
  'Damaged package',
  'Other',
] as const;
export type Outcome = 'delivered' | 'retry' | 'failed';
export interface Attempt {
  stop: number;
  outcome: Outcome;
  wait: number;
  reason?: string;
  at?: string;
}

export function stopStatus(attempts: Attempt[], id: number, returned = false) {
  switch (attempts.findLast((a) => a.stop === id)?.outcome) {
    case 'delivered':
      return 'Delivered';
    case 'retry':
      return 'Reattempt';
    case 'failed':
      return returned ? 'Returned' : 'Return pending';
    default:
      return 'Pending';
  }
}
export function stats(attempts: Attempt[], total: number) {
  const visited = new Set<number>();
  let delivered = 0,
    first = 0,
    failed = 0,
    wait = 0;
  for (const a of attempts) {
    wait += a.wait;
    if (a.outcome === 'delivered') {
      delivered++;
      if (!visited.has(a.stop)) first++;
    } else if (a.outcome === 'failed') failed++;
    visited.add(a.stop);
  }
  return {
    delivered,
    failed,
    first,
    wait,
    pending: total - visited.size,
    queued: visited.size - delivered - failed,
  };
}

// Only the tail changes. Append after every already scheduled customer,
// immediately before the depot. Preserve the driven path and prior estimates.
export async function appendVisit(
  trip: Trip,
  last: number,
  retry: number | undefined,
  solve: (request: RouteRequest) => Promise<RouteResult>,
  origin?: number,
  disruptions: Disruption[] = [],
) {
  const { stops, loop } = trip;
  const extra = retry ? [stops[retry]] : [];
  if (origin !== undefined && disruptions.length) {
    const plan = await solve({
      stops: [stops[0], ...extra],
      loop,
      dispatch: { origin, disruptions, priority: extra.length, background: trip.vehicle?.traffic },
    });
    return plan.original.legs;
  }
  const plan = await solve({
    stops: [stops[last], ...extra, ...(loop ? [stops[0]] : [])],
    loop: false,
  });
  return plan.original.legs;
}

export function extendRoute(
  base: Route,
  order: number[],
  loop: boolean,
  tail?: Route['legs'],
): Route {
  if (!tail) return base;
  const legs = [...base.legs.slice(0, base.order.at(-1) === 0 ? -1 : undefined), ...tail];
  return {
    legs,
    meters: legs.reduce((sum, l) => sum + l.meters, 0),
    order: [0, ...order, ...(loop ? [0] : [])],
  };
}
