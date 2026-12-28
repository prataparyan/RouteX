import type { Point, Route, RouteRequest, RouteResult } from '../shared.ts';
import { history, needsDepot, type Assignment } from './manifest.ts';
import { extendRoute } from './attempts.ts';
import { makeTimeline, sample } from './simulation.ts';

export interface PriorityChange {
  stop: number;
  visit: number;
  at: number;
  before: number;
  after: number;
  meters: number;
  seconds: number;
}

// Keep the original manifest indices stable, including parcels at identical addresses.
export function deliveryRoute(b: Assignment, original: Route): Route {
  const base = b.firstLegs
    ? { ...original, legs: b.firstLegs, order: [0, ...b.order!.slice(0, b.firstLegs.length)] }
    : original;
  return extendRoute(base, b.order!, needsDepot(b), b.tail);
}

export function currentPass(b: Assignment, locked: number) {
  const round = b.rounds?.at(-1);
  return b.order?.slice(locked, round ? round.from + round.count : b.trip.stops.length - 1) ?? [];
}

export function priorityIds(b: Assignment, locked: number) {
  const pending = currentPass(b, locked);
  const start = b.rounds?.at(-1)?.from ?? 0;
  return [
    ...new Set(
      (b.requests ?? [])
        .filter((c) => c.visit >= start && pending.includes(c.stop))
        .map((c) => c.stop),
    ),
  ];
}

export async function prioritize(
  b: Assignment,
  stop: number,
  elapsed: number,
  points: Point[],
  compute: (body: RouteRequest) => Promise<RouteResult>,
  beforeDeparture = false,
  waiting = 0,
) {
  const visits = history(b);
  const visit = visits.length;
  const trip = { ...b.trip, loop: needsDepot(b) };
  const initial = (await compute(b.trip)).optimized;
  const route = deliveryRoute(b, initial);
  const build = (r: Route) => makeTimeline(r, points, trip, [], undefined, visits, 0, b.rounds);
  const t = build(route);
  const leg = t.legs[visit];
  const start =
    (t.legs[visit - 1]?.departure ?? 0) + (b.rounds?.find((r) => r.from === visit)?.wait ?? 0);
  const last = b.requests?.[0];
  // The clock is bounded by the current leg. A handover already in progress is locked.
  if (!leg?.stop || elapsed < Math.max(start, last?.at ?? 0) - 1e-5 || elapsed > leg.arrival + 1e-5)
    throw Object.assign(Error('Your position changed. Refresh the route.'), { status: 409 });
  const f = sample(t, elapsed, visit);
  const serving = !beforeDeparture && f.serving;
  const locked = visit + Number(serving);
  const pending = currentPass(b, locked);
  if (!pending.includes(stop) || (!beforeDeparture && stop === pending[0]))
    throw Object.assign(Error('Choose a later package in this round.'), { status: 409 });
  const priority = [stop, ...priorityIds(b, locked).filter((id) => id !== stop)];
  const ids = [0, ...priority, ...pending.filter((id) => !priority.includes(id))];
  const position = f.position!;
  const anchor = beforeDeparture
    ? leg.begin
    : serving
      ? leg.end
      : Math.min(leg.end, position.vertex + Number(position.ratio > 0));
  const deferred = b.order!.slice(locked + pending.length);
  const tail = (
    await compute({
      stops: ids.map((id) => trip.stops[id]),
      loop: trip.loop && !deferred.length,
      dispatch: { origin: t.ids[anchor], priority: priority.length, disruptions: [] },
    })
  ).optimized;
  const order = [
    ...b.order!.slice(0, locked),
    ...tail.order.filter(Boolean).map((id) => ids[id]),
    ...deferred,
  ];
  const legs = [...route.legs.slice(0, locked), ...tail.legs];
  // Complete the current directed edge before turning. The travelled prefix
  // retains its original edge costs so the odometer and fuel never jump.
  if (!serving && anchor > leg.begin) {
    const carry = leg.costs.slice(0, anchor - leg.begin);
    const next = legs[locked];
    legs[locked] = {
      path: [...t.ids.slice(leg.begin, anchor), ...next.path],
      costs: [...carry, ...next.costs!],
      meters: carry.reduce((s, c) => s + c.meters, next.meters),
    };
  }
  if (deferred.length) {
    const retry = await compute({
      stops: [trip.stops[0], ...deferred.map((id) => trip.stops[id])],
      loop: trip.loop,
      dispatch: { origin: legs.at(-1)!.path.at(-1)!, priority: deferred.length, disruptions: [] },
    });
    legs.push(...retry.original.legs);
  }
  const n = trip.stops.length - 1;
  const next = { ...b, order, firstLegs: legs.slice(0, n), tail: legs.slice(n) };
  const updated = build(deliveryRoute(next, initial));
  const drift = serving ? waiting - (leg.departure - leg.arrival) : 0;
  const change: PriorityChange = {
    stop,
    visit,
    at: elapsed,
    before: t.legs[locked + pending.indexOf(stop)].arrival + drift,
    after: updated.legs[locked].arrival + drift,
    meters: updated.distance - t.distance,
    seconds: updated.seconds - t.seconds,
  };
  return { ...next, requests: [change, ...(b.requests ?? [])] };
}
