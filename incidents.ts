import { isRecord, traffic, type RouteResult } from './shared.ts';
import { disconnected, snap, streetMap as geo } from './network.ts';
import { requireInput as check } from './runtime.ts';
import { conditions, history, needsDepot, type Assignment, type Vehicle } from './src/manifest.ts';
import { planRound, roundComplete } from './src/rounds.ts';
import {
  currentTrip,
  currentConditions,
  repairOf,
  repairTime,
  routeFloor,
  type RunEvent,
} from './src/incidents.ts';
import { deliveryTimeline, deliveryRoute, priorityIds, replan } from './src/priority.ts';
import { roadName, upcomingRoads, currentEdge, updateTraffic } from './src/dispatch.ts';
import { rates, sample, type Rate } from './src/simulation.ts';

type Compute = (body: unknown) => Promise<RouteResult>;

// If a previously attempted address was cut off, optimize the reachable
// retry stops first. With no safe next visit, wait for a reopening before
// presenting the round review. Never consume an attempt for a closed road.
export async function retryPlan(job: Assignment, compute: Compute): Promise<Assignment> {
  const visits = history(job);
  const from = visits.length;
  const last = visits.at(-1)!.stop;
  const origin = snap(job.trip.stops[last]).node;
  const loop = needsDepot(job);
  const order = job.order!;
  const outstanding = order.slice(from);
  const fifo = outstanding.filter((id) => !job.inaccessible?.includes(id));
  const held = outstanding.filter((id) => job.inaccessible?.includes(id));
  const blocked = !!held.length || !!job.inaccessible?.includes(0);
  const retry = fifo.length
    ? await planRound(
        { ...currentTrip(job), loop: loop && !blocked },
        fifo,
        from,
        origin,
        last,
        compute,
        job.disruptions,
      )
    : undefined;
  const legs = retry?.legs ?? [];
  const end = legs.at(-1)?.path.at(-1) ?? origin;
  const parked = Array.from({ length: held.length + Number(loop && blocked) }, () => ({
    meters: 0,
    path: [end],
    costs: [],
  }));
  return {
    ...job,
    order: [...order.slice(0, from), ...(retry?.order ?? []), ...held],
    tail: [...(job.tail ?? []).slice(0, from - (job.trip.stops.length - 1)), ...legs, ...parked],
    rounds: retry
      ? [...(job.rounds ?? []), { ...retry.round, count: outstanding.length }]
      : job.rounds,
    blockedFrom: blocked ? from + fifo.length : undefined,
  };
}

export async function recordIncident(
  b: Assignment,
  input: Record<string, unknown>,
  compute: Compute,
  now: number,
): Promise<Assignment> {
  const { issue, elapsed, rate } = input;
  const visit = history(b).length;
  const repair = repairOf(b);
  check(
    isRecord(issue) &&
      typeof elapsed === 'number' &&
      Number.isFinite(elapsed) &&
      rates.includes(rate as Rate),
    'Choose an issue and a valid position.',
  );
  const { kind, road } = issue;
  if (Boolean(repair) !== (kind === 'ready') || (repair && elapsed !== repair.at))
    throw Object.assign(Error('Check the current repair status before continuing.'), {
      status: 409,
    });
  const result = await compute(b.trip);
  const t = deliveryTimeline(b, result.optimized, geo.points);
  const leg = t.legs[visit];
  const start =
    (t.legs[visit - 1]?.departure ?? 0) + (b.rounds?.find((r) => r.from === visit)?.wait ?? 0);
  const stranded = visit === b.blockedFrom;
  check(!stranded || kind === 'clear', 'Reopen a road to continue this trip.');
  const floor = Math.max(start, routeFloor(b, visit));
  if (!leg || elapsed < floor - 1e-6 || (stranded ? elapsed !== floor : elapsed >= leg.arrival))
    throw Object.assign(Error('Your position changed. Review the current stop.'), { status: 409 });
  const frame = sample(t, elapsed, visit);
  const route = deliveryRoute(b, result.optimized);
  const state = currentConditions(b);
  let disruptions = b.disruptions ?? [];
  let title: string;
  let hold: RunEvent['repair'];
  if (kind === 'condition' || kind === 'ready') {
    check(
      typeof issue.condition === 'string' && Object.hasOwn(conditions, issue.condition),
      'Choose a vehicle condition.',
    );
    state.condition = issue.condition as Vehicle['condition'];
    title = (repair ? 'Repair complete' : 'Vehicle condition') + ' · ' + state.condition;
    if (repair) hold = { at: frame.raw, duration: repairTime(repair, now) };
  } else if (kind === 'repair') {
    title = 'Vehicle breakdown';
  } else if (kind === 'traffic' && road === undefined) {
    check(
      typeof issue.level === 'string' && Object.hasOwn(traffic, issue.level),
      'Choose a traffic level.',
    );
    state.traffic = issue.level as Vehicle['traffic'];
    disruptions = updateTraffic(disruptions, undefined, state.traffic);
    title =
      state.traffic === 'Clear'
        ? 'Traffic cleared · Remaining trip'
        : state.traffic + ' traffic · Remaining trip';
  } else {
    check(
      typeof road === 'number' && Number.isInteger(road) && geo.roads[road],
      'Select a road section.',
    );
    const existing = disruptions.find((d) => d.road === road);
    const name = roadName(geo, road);
    disruptions = disruptions.filter((d) => d.road !== road);
    if (kind === 'clear') {
      check(existing, 'That section is already clear.');
      title = 'Cleared · ' + name;
    } else {
      check(
        existing?.kind !== 'block' &&
          (existing ||
            upcomingRoads({ timeline: t, frame, route, result, geo }).some((d) => d.road === road)),
        'Choose an upcoming, open road.',
      );
      if (kind === 'block') {
        disruptions.push({ road, kind });
        title = 'Road blocked · ' + name;
      } else {
        check(
          kind === 'traffic' &&
            typeof issue.level === 'string' &&
            Object.hasOwn(traffic, issue.level),
          'Choose a road traffic level.',
        );
        const level = issue.level as Vehicle['traffic'];
        disruptions = updateTraffic(disruptions, road, level);
        title = (level === 'Clear' ? 'Traffic cleared' : level + ' traffic') + ' · ' + name;
      }
    }
  }
  const event: RunEvent = {
    ...state,
    kind,
    title,
    paused: kind !== 'ready' && input.paused === true,
    road: typeof road === 'number' ? road : undefined,
    visit,
    timestamp: now,
    at: elapsed + (hold?.duration ?? 0),
    rate: repair?.rate ?? (rate as Rate),
    distance: frame.distance,
    currentEdge: currentEdge(t, frame, geo, disruptions),
    liters: frame.liters,
    meters: 0,
    seconds: 0,
    repair: hold,
  };
  let next: Assignment = { ...b, disruptions, incidents: [...(b.incidents ?? []), event] };
  if (kind === 'block' || kind === 'clear' || kind === 'traffic') {
    const pos = frame.position!;
    const anchor = Math.min(leg.end, pos.vertex + Number(pos.ratio > 0));
    const solve = (isolated?: number[]) =>
      replan(next, route, t, visit, anchor, false, priorityIds(b, visit), compute, isolated);
    try {
      next = await solve();
    } catch (err) {
      if (!isRecord(err) || err.code !== 'UNREACHABLE') throw err;
      const required = new Set([...b.order!.slice(visit), ...(needsDepot(b) ? [0] : [])]);
      const isolated = disconnected(t.ids[anchor], b.trip.stops, disruptions).filter((i) =>
        required.has(i),
      );
      if (!isolated.length) throw err;
      next = await solve(isolated);
    }
  }
  if (stranded && roundComplete(next.order!, history(next), next.rounds ?? []))
    next = await retryPlan(next, compute);
  event.onHold = next.blockedFrom !== undefined;
  const updated = deliveryTimeline(next, result.optimized, geo.points);
  if (next.blockedFrom === undefined && b.blockedFrom === undefined) {
    event.meters = updated.distance - t.distance;
    event.seconds = updated.seconds - t.seconds;
  } else event.seconds = hold?.duration ?? 0;
  return next;
}
