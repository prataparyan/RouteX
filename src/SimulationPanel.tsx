import {
  ChevronDown,
  ChevronUp,
  Pause,
  Play,
  RotateCcw,
  Truck,
  Zap,
  ChevronRight,
  ChartNoAxesColumn,
  TrendingDown,
  ArrowRight,
  PackageCheck,
} from 'lucide-react';
import { kg, mileage } from './manifest.ts';
import { rates } from './simulation.ts';
import type { Playback } from './usePlayback.ts';
import type { RouteMode } from '../shared.ts';

import { eta, km, money, duration } from './format.ts';
import { changeSummary } from './EventForm.tsx';
const names = { optimized: 'Optimized', original: 'Original' };
interface PanelProps {
  playback: Playback;

  startMinutes: number;
  compact: boolean;
  collapse: () => void;
  inject: () => void;
  history: () => void;
}
function Comparison({ playback }: Pick<PanelProps, 'playback'>) {
  const { original: a, optimized: b } = playback.plans!;
  const { drops } = a;
  const savings = a.distance ? (100 * (a.distance - b.distance)) / a.distance : 0;
  const rows = [
    ['Distance', km(a.distance), km(b.distance)],
    ['Est. time', duration(a.seconds), duration(b.seconds)],
    ['Fuel', a.liters.toFixed(2) + ' L', b.liters.toFixed(2) + ' L'],
    ['Fuel cost', money(a.cost), money(b.cost)],
    ['Delivered', drops + ' / ' + drops, drops + ' / ' + drops],
  ];
  return (
    <>
      <table aria-label="Completed simulations">
        <thead>
          <tr>
            <th>Metric</th>
            <th>Original</th>
            <th>Optimized</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, first, second]) => (
            <tr key={label}>
              <th>{label}</th>
              <td>{first}</td>
              <td>{second}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="savings">
        <TrendingDown /> {savings.toFixed(1)}% shorter{' '}
        <span>
          {money(Math.abs(a.cost - b.cost))} {a.cost >= b.cost ? 'saved' : 'extra'}
        </span>
      </div>
      <button className="primary replay" onClick={() => playback.start('original', true)}>
        <RotateCcw /> Replay both
      </button>
    </>
  );
}
export default function SimulationPanel({
  playback,
  startMinutes,
  compact,
  collapse,
  inject,
  history,
}: PanelProps) {
  const { player, frame, timeline, start, toggle, setRate } = playback;
  const { scenario } = playback;
  if (!timeline || (!timeline.drops && !scenario)) return null;
  const { mode, phase, rate, auto, finished } = player;
  const other: RouteMode = mode === 'original' ? 'optimized' : 'original';
  const ready = phase === 'ready',
    done = phase === 'finished';
  const compare = done && finished[other];
  const { trip, drops } = timeline;
  const leg = frame ? frame.leg : timeline.legs[0];
  const progress = frame?.progress ?? 0;
  const status = ready
    ? 'Ready'
    : done
      ? 'Complete'
      : phase === 'paused'
        ? 'Paused'
        : frame?.repair
          ? 'Repair'
          : frame?.serving
            ? 'At stop'
            : 'Live';
  const title = scenario
    ? 'Replanned route'
    : compare
      ? 'Trip comparison'
      : ready
        ? 'Route simulation'
        : names[mode] + ' route';
  const playButton = ready || phase === 'paused';
  const controls = (
    <div className="controls">
      {!ready && (
        <button
          className="outline"
          title="Restart simulation"
          aria-label="Restart simulation"
          onClick={() => start(auto ? 'original' : mode, auto)}
        >
          <RotateCcw />
        </button>
      )}
      <button className="primary" onClick={() => (ready ? start(mode) : toggle())}>
        {playButton ? <Play fill="currentColor" /> : <Pause fill="currentColor" />}
        {ready ? 'Start simulation' : playButton ? 'Resume' : 'Pause'}
      </button>
      <label className="rate">
        <select
          aria-label="Playback speed"
          value={rate}
          onChange={(e) => setRate(Number(e.target.value) as typeof rate)}
        >
          {rates.map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
        <ChevronDown />
      </label>
    </div>
  );
  return (
    <section
      className={'panel ' + phase + (compact ? ' compact' : '')}
      aria-label="Route simulation"
    >
      <header>
        {compare ? <ChartNoAxesColumn /> : done ? <PackageCheck /> : <Truck />}
        <h2>{title}</h2>
        {!compare && (
          <span role="status" className="status">
            {status}
          </span>
        )}
        <button
          onClick={collapse}
          aria-label={compact ? 'Expand dashboard' : 'Collapse dashboard'}
          aria-expanded={!compact}
        >
          {compact ? <ChevronUp /> : <ChevronDown />}
        </button>
      </header>
      {compact ? (
        !ready && !done && controls
      ) : compare ? (
        <Comparison playback={playback} />
      ) : (
        <>
          {auto && (
            <div className="sequence">Auto Compare · Run {mode === 'original' ? 1 : 2} of 2</div>
          )}
          {scenario && (
            <button onClick={history} className="impact">
              <span>
                <strong>{scenario.changes[0].title}</strong>
                {changeSummary(scenario.changes[0], startMinutes)}
              </span>
              <ChevronRight />
            </button>
          )}
          {leg && (
            <div className="next">
              <div>
                <small>
                  {frame?.serving
                    ? 'Delivering at'
                    : ready
                      ? 'First stop'
                      : scenario?.priority.includes(trip.stops[leg.stop])
                        ? 'Urgent stop'
                        : 'Next stop'}
                </small>
                <strong>
                  {leg.stop
                    ? trip.stops[leg.stop].name
                    : trip.loop
                      ? 'Return to hub'
                      : 'End of route'}
                </strong>
              </div>
              <div>
                <small>
                  {frame?.repair ? 'Repair left' : frame?.serving ? 'Service left' : 'ETA'}
                </small>
                <strong>
                  {frame?.repair
                    ? duration(frame.repair)
                    : frame?.serving
                      ? duration(leg.departure - frame.elapsed)
                      : eta(startMinutes + leg.arrival / 60)}
                </strong>
              </div>
            </div>
          )}
          {frame && (
            <dl>
              <div>
                <dt>Elapsed time</dt>
                <dd>{duration(frame.elapsed)}</dd>
              </div>
              <div>
                <dt>Covered</dt>
                <dd>{km(frame.distance)}</dd>
              </div>
              <div>
                <dt>Remaining</dt>
                <dd>{km(Math.max(0, timeline.distance - frame.distance))}</dd>
              </div>
              <div>
                <dt>Fuel used</dt>
                <dd>{frame.liters.toFixed(2)} L</dd>
              </div>
              <div>
                <dt>Fuel cost</dt>
                <dd>{money(frame.cost)}</dd>
              </div>
              <div>
                <dt>Trip clock</dt>
                <dd>{eta(startMinutes + Math.floor(frame.elapsed / 60))}</dd>
              </div>
            </dl>
          )}
          <div className="loadLine">
            <span>
              {kg(frame?.load ?? timeline.cargo.initial)} {frame ? 'on board' : 'to load'}
            </span>
            <b>{(frame?.efficiency ?? mileage(trip, timeline.cargo.initial)).toFixed(2)} km/L</b>
          </div>
          <div className="progressLabel">
            <span>
              {frame?.delivered ?? 0} of {drops} delivered
            </span>
            <b>{done ? 100 : Math.floor(progress * 100)}%</b>
          </div>
          <progress aria-label="Trip progress" max={1} value={progress} />
          {done && scenario ? (
            <button className="primary replay" onClick={() => playback.reset()}>
              Return to saved plan <ArrowRight />
            </button>
          ) : done ? (
            <div className="controls">
              <button className="outline" aria-label="Replay route" onClick={() => start(mode)}>
                <RotateCcw />
              </button>
              <button className="primary" onClick={() => start(other)}>
                Run {names[other]} <ArrowRight />
              </button>
            </div>
          ) : (
            controls
          )}
          {!ready && !done && (
            <button className="inject" disabled={!!frame?.repair} onClick={inject}>
              <Zap /> Inject event
            </button>
          )}
        </>
      )}
    </section>
  );
}
