import type {
  Disruption,
  Point,
  Route,
  RouteRequest,
  RouteResult,
  Stop,
  StreetData,
} from '../shared.ts';
import { planRound, roundComplete } from './rounds.ts';
import { makeTimeline, type Timeline, type Frame } from './simulation.ts';

import { capacityError, validWeight, roundKg } from './manifest.ts';
export type Incident =
  | { kind: 'priority' | 'cancel'; stop: Stop }
  | { kind: 'new'; stop: Stop }
  | { kind: 'repair'; minutes: number }
  | Disruption;

export interface Change {
  title: string;
  at: number;
  meters: number;
  seconds: number;
  previousETA?: number;
  eta?: number;
}
export interface Scenario {
  result: RouteResult;
  timeline: Timeline;
  priority: Stop[];
  disruptions: Disruption[];
  changes: Change[];
}
export interface Snapshot {
  timeline: Timeline;
  frame: Frame;
  route: Route;
  result: RouteResult;
  geo: StreetData;
  scenario?: Scenario;
}

export function pending({ timeline, frame }: Snapshot) {
  return timeline.legs
    .slice(frame.visited + Number(frame.serving))
    .filter((l) => l.stop !== 0 && !timeline.attempts.some((a) => a.stop === l.stop))
    .map((l) => ({ stop: timeline.trip.stops[l.stop], eta: l.arrival }));
}

export function upcomingRoads({ timeline, frame, geo, scenario }: Snapshot) {
  const { ids } = timeline;
  const lookup = new Map<string, number>();
  geo.roads.forEach(([, nodes], road) => {
    for (let j = 1; j < nodes.length; j++) {
      lookup.set(nodes[j - 1] + ',' + nodes[j], road);
      lookup.set(nodes[j] + ',' + nodes[j - 1], road);
    }
  });
  const seen = new Set<number>();
  const first = anchorIndex(timeline, frame);
  const choices = [];
  for (let i = first; i < ids.length - 1; i++) {
    const road = lookup.get(ids[i] + ',' + ids[i + 1]);
    if (road === undefined || seen.has(road)) continue;
    seen.add(road);
    choices.push({
      road,
      name: roadName(geo, road),
      distance: timeline.offsets[i] - frame.distance,
      slowed: scenario?.disruptions.some((r) => r.road === road && r.kind === 'traffic'),
    });
  }
  return choices;
}
export function roadName(geo: StreetData, road: number) {
  return geo.roads[road][3] || 'Local road ' + (road + 1);
}

function anchorIndex(t: Timeline, f: Frame) {
  if (f.serving) return f.leg!.end;
  const p = f.position!;
  // A mid-edge turn could violate a one-way road. Keep the rest of that
  // edge at its current speed and branch at the first legal junction.
  return Math.min(t.ids.length - 1, p.vertex + Number(p.ratio > 0));
}

export async function dispatch(
  s: Snapshot,
  event: Incident,
  solve: (body: RouteRequest) => Promise<RouteResult>,
): Promise<Scenario> {
  const { timeline: t, frame: f, route, scenario: prev, geo } = s;
  if (!f.leg || !f.position || f.repair) throw Error('Wait for the vehicle to be available.');
  const { trip } = t;
  const locked = f.visited + Number(f.serving);
  const anchor = anchorIndex(t, f);
  // Keep the current retry plan separate from newly added first visits.
  const retries = t.legs
    .slice(locked)
    .map((l) => l.stop)
    .filter((id) => t.attempts.some((a) => a.stop === id));
  let queue = pending(s).map((x) => x.stop);
  let priority = (prev?.priority ?? []).filter((stop) => queue.includes(stop));
  let disruptions = prev?.disruptions ?? [];
  let holds = t.holds;
  let cargo = t.cargo;
  let title: string, customer: Stop | undefined;
  switch (event.kind) {
    case 'priority':
    case 'new':
      if (event.kind === 'priority' && !queue.includes(event.stop))
        throw Error('Only pending stops can be prioritized.');
      if (event.kind === 'new') {
        if (t.drops >= 50) throw Error('Maximum of 50 deliveries per trip.');
        if (trip.vehicle) {
          const kg = event.stop.weight_kg;
          if (!validWeight(kg)) throw Error('Enter a positive package weight in kg.');
          const error = capacityError(roundKg(f.load + kg), trip.vehicle);
          if (error) throw Error(error);
          cargo = {
            ...cargo,
            pickups: [...cargo.pickups, { kg, distance: f.distance, raw: f.raw }],
          };
        }
        queue.push(event.stop);
      }
      customer = event.stop;
      priority = [event.stop, ...priority.filter((stop) => stop !== event.stop)];
      title =
        (event.kind === 'new' ? 'New urgent stop' : 'Priority request') + ' · ' + event.stop.name;
      break;
    case 'cancel':
      if (!queue.includes(event.stop)) throw Error('Only pending stops can be cancelled.');
      queue = queue.filter((stop) => stop !== event.stop);
      priority = priority.filter((stop) => stop !== event.stop);
      title = 'Cancelled · ' + event.stop.name;
      break;
    case 'block':
    case 'traffic':
      if (
        !upcomingRoads(s).some(
          (r) => r.road === event.road && !(event.kind === 'traffic' && r.slowed),
        )
      )
        throw Error('Choose a road that is still ahead.');
      disruptions = [...disruptions.filter((r) => r.road !== event.road), event];
      title =
        (event.kind === 'block' ? 'Closed' : (event.level ?? 'Heavy') + ' traffic') +
        ' · ' +
        roadName(geo, event.road);
      break;
    case 'repair':
      if (!Number.isInteger(event.minutes) || event.minutes < 1 || event.minutes > 180)
        throw Error('Choose 1–180 minutes.');
      holds = [...holds, { at: f.raw, duration: event.minutes * 60 }];
      title = 'Breakdown · ' + event.minutes + ' min repair';
      break;
  }
  const pendingStops = [...priority, ...queue.filter((stop) => !priority.includes(stop))];
  const response = await solve({
    stops: [trip.stops[0], ...pendingStops],
    loop: trip.loop && !retries.length,
    dispatch: {
      origin: t.ids[anchor],
      priority: priority.length,
      disruptions,
      background: trip.vehicle?.traffic,
    },
  });
  if (!response.rerouted) throw Error('Restart the RouteX server to enable live routing.');
  const head = route.order.slice(0, locked + 1);
  const unique = [...new Set(head)];
  const stops = [...unique.map((i) => trip.stops[i]), ...pendingStops];
  const snapped = [...unique.map((i) => s.result.snapped[i]), ...response.snapped.slice(1)];
  // Reindex stops, retaining their identities even for duplicate names or locations.
  const prefix = route.legs.slice(0, locked);
  const begin = f.serving ? anchor : f.leg.begin;
  const carry = t.ids.slice(begin, anchor + 1);
  const costs = f.leg.costs.slice(0, anchor - begin);
  const carried = costs.reduce((sum, c) => sum + c.meters, 0);
  // If a cancellation removes the last unvisited address, start the next
  // pass here. Keep the rest of the current edge before the first turn.
  const transition =
    event.kind === 'cancel' &&
    !queue.length &&
    roundComplete([...head.slice(1), ...retries], t.attempts, t.rounds)
      ? await planRound(trip, retries, locked, t.ids[anchor], undefined, solve, disruptions)
      : undefined;
  const rounds = [...t.rounds];
  if (transition) {
    const extra = Math.max(0, t.offsets[anchor] - f.distance);
    const seconds = extra
      ? ((t.weights[anchor] - t.weights[f.position.vertex]) * (1 - f.position.ratio) * 3.6) /
        t.speed
      : 0;
    const r = transition.round;
    rounds.push({
      ...r,
      meters: r.meters + extra,
      fifoMeters: r.fifoMeters + extra,
      seconds: r.seconds + seconds,
      fifoSeconds: r.fifoSeconds + seconds,
      split: { elapsed: f.elapsed, distance: f.distance, liters: f.liters },
    });
  }
  async function join(tail: Route): Promise<Route> {
    const legs = [...prefix, ...tail.legs];
    const order = [
      ...head.map((id) => unique.indexOf(id)),
      ...tail.order.slice(1).map((i) => (i ? i + unique.length - 1 : 0)),
    ];
    if (transition) {
      legs.push(...transition.legs);
      order.push(...transition.order.map((id) => unique.indexOf(id)));
      if (trip.loop) order.push(0);
    } else if (retries.length) {
      const origin = tail.legs.at(-1)?.path.at(-1) ?? t.ids[anchor];
      const retryPlan = await solve({
        stops: [trip.stops[0], ...retries.map((i) => trip.stops[i])],
        loop: trip.loop,
        dispatch: {
          origin,
          priority: retries.length,
          disruptions,
          background: trip.vehicle?.traffic,
        },
      });
      legs.push(...retryPlan.original.legs);
      order.push(...retries.map((id) => unique.indexOf(id)));
      if (trip.loop) order.push(0);
    }
    const first = legs[locked];
    if (carry.length > 1) {
      if (first) {
        legs[locked] = {
          path: [...carry.slice(0, -1), ...first.path],
          meters: carried + first.meters,
          costs: [...costs, ...first.costs!],
        };
      } else {
        // Last delivery cancelled while moving. Stop at the next junction.
        legs.push({ path: carry, meters: carried, costs });
        order.push(0);
      }
    }
    return { legs, order, meters: legs.reduce((sum, l) => sum + l.meters, 0) };
  }
  const result = {
    ...response,
    snapped,
    original: await join(response.original),
    optimized: await join(response.optimized),
  };
  const attempts = t.attempts.map((a) => ({ ...a, stop: unique.indexOf(a.stop) }));
  const timeline = makeTimeline(
    result.optimized,
    geo.points,
    { ...trip, stops },
    holds,
    cargo,
    attempts,
    0,
    rounds,
  );
  const arrival = (plan: Timeline) =>
    plan.legs.find((l) => plan.trip.stops[l.stop] === customer)?.arrival;
  const change: Change = {
    title,
    at: f.elapsed,
    meters: timeline.distance - t.distance,
    seconds: timeline.seconds - t.seconds,
    previousETA: arrival(t),
    eta: arrival(timeline),
  };
  return { result, timeline, priority, disruptions, changes: [change, ...(prev?.changes ?? [])] };
}

// Project a click onto the nearest eligible road in the offline graph.
export function closestRoad(geo: StreetData, roads: number[], [lat, lng]: Point) {
  const scale = Math.cos((lat * Math.PI) / 180);
  let best = Infinity,
    pick: number | undefined;
  for (const id of roads) {
    const nodes = geo.roads[id][1];
    for (let i = 1; i < nodes.length; i++) {
      const [a, b] = geo.points[nodes[i - 1]],
        [c, d] = geo.points[nodes[i]];
      const x = (b - lng) * scale,
        y = a - lat,
        dx = (d - b) * scale,
        dy = c - a;
      const u = Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy || 1)));
      const dist = Math.hypot(x + u * dx, y + u * dy);
      if (dist < best) {
        best = dist;
        pick = id;
      }
    }
  }
  return best * 111320 < 90 ? pick : undefined;
}
