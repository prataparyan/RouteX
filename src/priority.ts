import type { Point, Route, RouteRequest, RouteResult } from '../shared.ts';
import { history, needsDepot, type Assignment } from './manifest.ts';
import { extendRoute } from './attempts.ts';
import { repairs, routeFloor, currentConditions } from './incidents.ts';
import { makeTimeline, sample, type Timeline } from './simulation.ts';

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

export function deliveryTimeline(b: Assignment, original: Route, points: Point[]) {
  return makeTimeline(
    deliveryRoute(b, original),
    points,
    { ...b.trip, loop: needsDepot(b) },
    repairs(b),
    undefined,
    history(b),
    b.returnWait,
    b.rounds,
    b.incidents,
    b.blockedFrom,
  );
}

// All saved route changes share one splice. Keep manifest numbers and previously
// traversed costs, even on a return leg or in a later attempt round.
export async function replan(
  b: Assignment,
  route: Route,
  t: Timeline,
  locked: number,
  anchor: number,
  serving: boolean,
  priority: number[],
  compute: (body: RouteRequest) => Promise<RouteResult>,
  isolated: number[] = [],
) {
  const pending = currentPass(b, locked);
  const held = pending.filter((id) => isolated.includes(id));
  const rest = pending.filter((id) => !isolated.includes(id));
  priority = priority.filter((id) => rest.includes(id));
  const ids = [0, ...priority, ...rest.filter((id) => !priority.includes(id))];
  const deferred = b.order!.slice(locked + pending.length);
  const loop = needsDepot(b);
  const blocked =
    held.length > 0 || isolated.includes(0) || deferred.some((id) => isolated.includes(id));
  const trip = b.trip;
  const dispatch = {
    origin: t.ids[anchor],
    priority: priority.length,
    disruptions: b.disruptions ?? [],
    background: currentConditions(b).traffic,
  };
  const tail = (
    await compute({
      stops: ids.map((id) => trip.stops[id]),
      loop: loop && !deferred.length && !blocked,
      dispatch,
    })
  ).optimized;
  const order = [
    ...b.order!.slice(0, locked),
    ...tail.order.filter(Boolean).map((id) => ids[id]),
    ...held,
    ...deferred,
  ];
  const legs = [...route.legs.slice(0, locked), ...tail.legs];
  const end = tail.legs.at(-1)?.path.at(-1) ?? dispatch.origin;
  if (!blocked && deferred.length) {
    const retry = await compute({
      stops: [trip.stops[0], ...deferred.map((id) => trip.stops[id])],
      loop,
      dispatch: { ...dispatch, origin: end, priority: deferred.length },
    });
    legs.push(...retry.original.legs);
  }
  // Preserve a slot for every outstanding parcel. These slots have no road
  // geometry, no ETA and cannot be confirmed while disconnected.
  const blockedFrom = blocked ? legs.length : undefined;
  while (legs.length < order.length + Number(loop))
    legs.push({ path: [end], meters: 0, costs: [] });
  const leg = t.legs[locked];
  if (!serving && anchor > leg.begin) {
    const carry = leg.costs.slice(0, anchor - leg.begin);
    const next = legs[locked];
    legs[locked] = {
      path: [...t.ids.slice(leg.begin, anchor), ...next.path],
      costs: [...carry, ...next.costs!],
      meters: carry.reduce((s, c) => s + c.meters, next.meters),
    };
  }
  const n = trip.stops.length - 1;
  return {
    ...b,
    order,
    firstLegs: legs.slice(0, n),
    tail: legs.slice(n),
    blockedFrom,
    inaccessible: blocked ? isolated : undefined,
  };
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

  const initial = (await compute(b.trip)).optimized;
  const route = deliveryRoute(b, initial);
  const t = deliveryTimeline(b, initial, points);
  const leg = t.legs[visit];
  const start =
    (t.legs[visit - 1]?.departure ?? 0) + (b.rounds?.find((r) => r.from === visit)?.wait ?? 0);

  // The clock is bounded by the current leg. A handover already in progress is locked.
  if (
    !leg?.stop ||
    elapsed < Math.max(start, routeFloor(b, visit)) - 1e-5 ||
    elapsed > leg.arrival + 1e-5
  )
    throw Object.assign(Error('Your position changed. Refresh the route.'), { status: 409 });
  const f = sample(t, elapsed, visit);
  const serving = !beforeDeparture && f.serving;
  const locked = visit + Number(serving);
  const pending = currentPass(b, locked);
  if (!pending.includes(stop) || (!beforeDeparture && stop === pending[0]))
    throw Object.assign(Error('Choose a later package in this round.'), { status: 409 });
  const priority = [stop, ...priorityIds(b, locked).filter((id) => id !== stop)];

  const position = f.position!;
  const anchor = beforeDeparture
    ? leg.begin
    : serving
      ? leg.end
      : Math.min(leg.end, position.vertex + Number(position.ratio > 0));
  const next = await replan(b, route, t, locked, anchor, serving, priority, compute);
  const updated = deliveryTimeline(next, initial, points);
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
