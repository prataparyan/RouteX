import { useEffect, useMemo, useState } from 'react';
import type { Route, RouteMode, RouteResult, StreetData } from '../shared.ts';
import { previewTrip, type Scenario } from './dispatch.ts';
import { repairOf, repairTime, routeFloor } from './incidents.ts';
import { deliveryRoute, deliveryTimeline } from './priority.ts';

import { appendVisit, extendRoute, type Outcome, type Attempt } from './attempts.ts';
import { pendingRound, planRound, startRound, roundComplete } from './rounds.ts';
import { request } from './utils.ts';
import type { Trip } from './utils.ts';
import type { Batch } from './matching.ts';
import {
  advanceRoute,
  confirmPreview,
  deliveryPlayer,
  initialPlayer,
  makeTimeline,
  play,
  playbackFrame,
  waitingSeconds,
  type Timeline,
  type Rate,
  type RunCheckpoint,
} from './simulation.ts';

const checkpointKey = (batch: string) => 'routex-drive-' + batch;
function checkpoint(batch: string): RunCheckpoint | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(checkpointKey(batch)) ?? 'null');
    if (saved) return { ...saved, visited: saved.visited ?? saved.confirmed };
  } catch {
    return undefined;
  }
}

function totals({ distance, seconds, liters, cost, delivered, drops, attempts }: Timeline) {
  return { distance, seconds, liters, cost, delivered, drops, attempts };
}

export function usePlayback(
  result: RouteResult | undefined,
  geo: StreetData,
  trip: Trip,
  blocked: boolean,
  initialMode: RouteMode = 'optimized',
  active?: Batch,
  previewId?: string,
  offset = 0,
) {
  const [player, set] = useState({ ...initialPlayer, mode: initialMode });
  const [completed, remember] = useState<Partial<Record<RouteMode, ReturnType<typeof totals>>>>({});
  const [scenario, update] = useState<Scenario>();
  const [preview, setPreview] = useState<{ route: Route; timeline: Timeline }>();
  const { mode, phase, rate, batchId, visited, elapsed, arrivedAt } = player;
  const plans = useMemo(
    () =>
      result && {
        original: makeTimeline(result.original, geo.points, trip),
        optimized: makeTimeline(result.optimized, geo.points, trip),
      },
    [result, geo, trip],
  );
  const live = useMemo(() => {
    if (!active?.order || !result) return;
    const route = deliveryRoute(active, result.optimized);
    const timeline = deliveryTimeline(active, result.optimized, geo.points);
    return { route, timeline };
  }, [result, active, geo, trip]);
  const plan = live ?? preview;
  const timeline = plan?.timeline ?? scenario?.timeline ?? plans?.[mode];
  const currentResult = useMemo(() => {
    const base = scenario?.result ?? result;
    return base && plan ? { ...base, [mode]: plan.route } : base;
  }, [scenario, result, plan, mode]);
  const runId = active?.id;
  const recorded = active?.attempts?.length ?? active?.confirmed.length ?? 0;
  const returned = !!active?.returned;
  const reviewing = !!pendingRound(active?.rounds ?? []);
  const repair = repairOf(active);
  const incidentCount = active?.incidents?.length ?? 0;
  const stranded = !!active && active.blockedFrom === recorded;
  const inSync =
    runId === batchId &&
    (!active ||
      ((player.incidentCount ?? 0) === incidentCount &&
        (phase === 'round') === reviewing &&
        visited === recorded &&
        (!returned || phase === 'finished')));
  // Only the server can advance a real batch. A refresh, a second tab or a
  // failed request must never acknowledge a package based on the clock.
  useEffect(() => {
    if (!runId || !live) return;
    const saved = checkpoint(runId);
    const floor = routeFloor(active!, recorded);
    const latest = active?.incidents?.at(-1);
    const event = latest?.visit === recorded ? latest : undefined;
    const resume: RunCheckpoint | undefined =
      !repair &&
      !stranded &&
      saved &&
      saved.visited === recorded &&
      (saved.incidentCount ?? 0) === incidentCount &&
      saved.elapsed >= floor
        ? saved
        : event || floor
          ? {
              visited: recorded,
              elapsed: floor,
              phase: repair || stranded || event?.paused ? 'paused' : 'playing',
              rate: event?.rate ?? saved?.rate ?? rate,
            }
          : undefined;
    set((old) => {
      if (
        old.batchId === runId &&
        old.visited === recorded &&
        (old.incidentCount ?? 0) === incidentCount &&
        old.elapsed >= floor &&
        (old.phase === 'round') === reviewing &&
        (!returned || old.phase === 'finished')
      )
        return old;
      return {
        ...deliveryPlayer(live.timeline, runId, recorded, returned, old.rate, resume),
        incidentCount,
      };
    });
  }, [runId, recorded, returned, live, batchId, reviewing]);
  const second = Math.floor(elapsed);
  useEffect(() => {
    if (!batchId || !inSync) return;
    try {
      if (phase === 'finished') sessionStorage.removeItem(checkpointKey(batchId));
      else
        sessionStorage.setItem(
          checkpointKey(batchId),
          JSON.stringify({ visited, phase, rate, elapsed, arrivedAt, incidentCount }),
        );
    } catch {
      /* Confirmed packages are still stored on the server. */
    }
  }, [batchId, inSync, phase, rate, visited, second, arrivedAt, incidentCount]);

  // Save geometry only when the route changes, independently of the tiny
  // clock checkpoints. Rebuild derived path, mileage and ETA arrays on reload.
  const previewKey = 'routex-preview-' + previewId;
  const planKey = previewKey + '-plan';
  const savePreview =
    !!previewId && !batchId && phase !== 'ready' && phase !== 'finished' && !player.auto;
  useEffect(() => {
    if (!savePreview) return;
    try {
      const t = preview?.timeline ?? scenario?.timeline;
      sessionStorage.setItem(
        planKey,
        JSON.stringify({
          completed,
          route: preview?.route,
          attempts: t?.attempts,
          rounds: t?.rounds,
          loop: t?.trip.loop,
          scenario: scenario && {
            result: scenario.result,
            disruptions: scenario.disruptions,
            changes: scenario.changes,
            priority: scenario.priority.map((stop) => scenario.timeline.trip.stops.indexOf(stop)),
            trip: scenario.timeline.trip,
            holds: scenario.timeline.holds,
            cargo: scenario.timeline.cargo,
            incidents: t?.incidents,
          },
        }),
      );
    } catch {
      clearPreview();
    }
  }, [planKey, savePreview, preview, scenario, completed]);
  function clearPreview() {
    try {
      sessionStorage.removeItem(previewKey);
      sessionStorage.removeItem(planKey);
    } catch {
      /* Browser storage is optional. */
    }
  }
  useEffect(() => {
    if (!previewId || batchId) return;
    if (phase === 'finished') return clearPreview();
    if (!savePreview) return;
    try {
      sessionStorage.setItem(previewKey, JSON.stringify(player));
    } catch {
      /* Simulation still works without tab storage. */
    }
  }, [previewKey, savePreview, phase, mode, rate, visited, second, arrivedAt, batchId]);
  const [, tickClock] = useState(0);
  useEffect(() => {
    if (phase !== 'waiting' && phase !== 'round' && !repair) return;
    const timer = setInterval(() => tickClock((n) => n + 1), 250);
    return () => clearInterval(timer);
  }, [phase, repair]);

  const running = phase === 'playing' && !blocked && !repair && !stranded && inSync;
  useEffect(() => {
    if (!running || !timeline) return;
    let id: number,
      last = performance.now();
    function tick(now: number) {
      const dt = now - last;
      if (dt >= 1000 / 40) {
        last = now;
        set((old) =>
          old.mode === mode && old.batchId === batchId
            ? advanceRoute(old, dt / 1000, timeline!)
            : old,
        );
      }
      id = requestAnimationFrame(tick);
    }
    const resetClock = () => {
      last = performance.now();
    };
    document.addEventListener('visibilitychange', resetClock);
    id = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener('visibilitychange', resetClock);
    };
  }, [running, timeline, mode, batchId]);
  const frame =
    timeline && inSync && phase !== 'ready' ? playbackFrame(timeline, player) : undefined;
  const downtime = repairTime(repair, Date.now() + offset);
  if (frame && repair) frame.elapsed += downtime;
  if (frame && (repair || stranded)) frame.speed = 0;
  return {
    repair,
    downtime,
    stranded,
    player,
    result: currentResult,
    comparison: plans && {
      original: (mode === 'original' ? timeline : completed.original) ?? plans.original,
      optimized: (mode === 'optimized' ? timeline : completed.optimized) ?? plans.optimized,
    },
    plans,
    restorePreview: () => {
      try {
        const value = previewId && sessionStorage.getItem(previewKey);
        const geometry = previewId && sessionStorage.getItem(planKey);
        if (value && geometry) {
          const saved = JSON.parse(geometry);
          const event = saved.scenario;
          if (event?.cargo?.pickups?.length) throw Error('Expired preview');
          const route = saved.route ?? event?.result.optimized;
          const data = event?.trip ?? trip;
          const restored =
            route &&
            makeTimeline(
              route,
              geo.points,
              { ...data, loop: saved.loop },
              event?.holds,
              event?.cargo,
              saved.attempts,
              0,
              saved.rounds,
              event?.incidents,
            );
          const resume = JSON.parse(value);
          if (resume.visited && restored?.attempts.length !== resume.visited)
            throw Error('Stale preview');
          remember(saved.completed ?? {});
          set(resume);
          update(
            event && {
              ...event,
              timeline: restored,
              priority: event.priority.map((i: number) => data.stops[i]),
            },
          );
          setPreview(saved.route && { route, timeline: restored });
          return;
        }
      } catch {
        /* Invalid storage starts a fresh preview. */
      }
      setPreview(undefined);
      update(undefined);
      set({ ...initialPlayer, rate, mode: 'optimized' });
    },
    scenario,
    reroute: (next: Scenario) => {
      setPreview(undefined);
      update(next);
      set((old) => {
        const rerouted = {
          ...old,
          auto: false,
          mode: 'optimized' as const,
          visited: frame?.visited ?? 0,
          finished: {},
          elapsed: Math.min(old.elapsed, next.timeline.seconds),
        };
        const stepped = advanceRoute({ ...rerouted, phase: 'playing' }, 0, next.timeline);
        if (old.auto && stepped.phase === 'waiting' && frame?.serving)
          stepped.arrivedAt = Date.now() - 1000 * (frame.elapsed - frame.leg!.arrival);
        return stepped.phase === 'playing' ? rerouted : stepped;
      });
    },
    timeline,
    frame,
    running,
    waiting: !!frame && (phase === 'waiting' || phase === 'round'),
    review: phase === 'round' && timeline ? pendingRound(timeline.rounds) : undefined,
    startPreviewRound: () => {
      if (!timeline || active || !currentResult || phase !== 'round') return;
      const rounds = startRound(timeline.rounds);
      const route = currentResult[mode];
      const next = makeTimeline(
        route,
        geo.points,
        timeline.trip,
        timeline.holds,
        timeline.cargo,
        timeline.attempts,
        0,
        rounds,
        timeline.incidents,
      );
      setPreview({ route, timeline: next });
      set(
        advanceRoute(
          {
            ...player,
            elapsed: player.elapsed + rounds.at(-1)!.wait!,
            phase: 'playing',
            arrivedAt: undefined,
          },
          0,
          next,
        ),
      );
    },
    confirmPreview: async (outcome: Outcome | 'returned', reason?: string) => {
      if (!timeline || !frame?.leg || active || !currentResult || phase !== 'waiting') return;
      const stop = frame.leg.stop;
      const wait = waitingSeconds(player);
      const attempts: Attempt[] =
        outcome === 'returned'
          ? timeline.attempts
          : [...timeline.attempts, { stop, outcome, reason, wait, at: new Date().toISOString() }];
      const loop = timeline.trip.loop || outcome === 'failed';
      const trip = { ...timeline.trip, loop };
      const liveTrip = { ...previewTrip(timeline), loop };
      let route = currentResult[mode];
      const order = route.order.filter(Boolean);
      const last = order.at(-1)!;
      const retry = outcome === 'retry' ? stop : undefined;
      if (retry) order.push(retry);
      let rounds = timeline.rounds;
      if (stop && roundComplete(order, attempts, rounds)) {
        const from = attempts.length;
        const plan = await planRound(
          liveTrip,
          order.slice(from),
          from,
          currentResult.snapped[stop].node,
          stop,
          (body) => request(JSON.stringify(body)),
          scenario?.disruptions,
        );
        rounds = [...rounds, plan.round];
        const legs = [...route.legs.slice(0, from), ...plan.legs];
        route = {
          order: [0, ...order.slice(0, from), ...plan.order, ...(loop ? [0] : [])],
          legs,
          meters: legs.reduce((n, l) => n + l.meters, 0),
        };
      } else if (retry || loop !== timeline.trip.loop) {
        const tail = await appendVisit(
          liveTrip,
          last,
          retry,
          (body) => request(JSON.stringify(body)),
          currentResult.snapped[last].node,
          scenario?.disruptions,
        );
        route = extendRoute(route, order, loop, tail);
      }
      const next = makeTimeline(
        route,
        geo.points,
        trip,
        timeline.holds,
        timeline.cargo,
        attempts,
        stop ? 0 : wait,
        rounds,
        timeline.incidents,
      );
      setPreview({ route, timeline: next });
      set(confirmPreview(player, next));
    },
    start: (target: RouteMode, auto = false) => {
      if (auto) remember({});
      else if (phase === 'finished' && !scenario && timeline)
        remember((old) => ({ ...old, [mode]: totals(timeline) }));
      clearPreview();
      setPreview(undefined);
      update(undefined);
      set((old) => play(old, target, auto));
    },
    toggle: () =>
      set((old) =>
        old.phase === 'playing' || old.phase === 'paused'
          ? { ...old, phase: old.phase === 'playing' ? 'paused' : 'playing' }
          : old,
      ),
    setRate: (rate: Rate) => set((old) => ({ ...old, rate })),
    reset: (target = mode) => {
      remember({});
      setPreview(undefined);
      if (previewId) clearPreview();
      update(undefined);
      set({ ...initialPlayer, rate, mode: target });
    },
  };
}
export type Playback = ReturnType<typeof usePlayback>;
