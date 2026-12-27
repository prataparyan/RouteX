import { useEffect, useMemo, useState } from 'react';
import type { RouteMode, RouteResult, StreetData } from '../shared.ts';
import type { Scenario } from './dispatch.ts';
import type { Trip } from './utils.ts';
import { advance, initialPlayer, makeTimeline, play, sample, type Rate } from './simulation.ts';

export function usePlayback(
  result: RouteResult | undefined,
  geo: StreetData,
  trip: Trip,
  blocked: boolean,
  initialMode: RouteMode = 'optimized',
) {
  const [player, set] = useState({ ...initialPlayer, mode: initialMode });
  const [scenario, update] = useState<Scenario>();
  const { mode, phase, rate } = player;
  const plans = useMemo(
    () =>
      result && {
        original: makeTimeline(result.original, geo.points, trip),
        optimized: makeTimeline(result.optimized, geo.points, trip),
      },
    [result, geo, trip],
  );
  const timeline = scenario?.timeline ?? plans?.[mode];
  const running = phase === 'playing' && !blocked;
  useEffect(() => {
    if (!running || !timeline) return;
    const duration = timeline.seconds;
    let id: number,
      last = performance.now();
    function tick(now: number) {
      const dt = now - last;
      if (dt >= 1000 / 40) {
        last = now;
        set((old) => (old.mode === mode ? advance(old, dt / 1000, duration) : old));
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
  }, [running, timeline, mode]);
  const frame = timeline && phase !== 'ready' ? sample(timeline, player.elapsed) : undefined;
  return {
    player,
    plans,
    scenario,
    reroute: (next: Scenario) => {
      update(next);
      set((old) => ({
        ...old,
        auto: false,
        mode: 'optimized',
        finished: {},
        elapsed: Math.min(old.elapsed, next.timeline.seconds),
        phase: old.elapsed >= next.timeline.seconds ? 'finished' : old.phase,
      }));
    },
    timeline,
    frame,
    running,
    start: (target: RouteMode, auto = false) => {
      update(undefined);
      set((old) => play(old, target, auto));
    },
    toggle: () => set((old) => ({ ...old, phase: old.phase === 'playing' ? 'paused' : 'playing' })),
    setRate: (rate: Rate) => set((old) => ({ ...old, rate })),
    reset: (target = mode) => {
      update(undefined);
      set({ ...initialPlayer, rate, mode: target });
    },
  };
}
export type Playback = ReturnType<typeof usePlayback>;
