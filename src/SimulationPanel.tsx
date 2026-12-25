import {
  ChevronDown,
  ChevronUp,
  Pause,
  Play,
  RotateCcw,
  Truck,
  ChartNoAxesColumn,
  TrendingDown,
  ArrowRight,
  PackageCheck,
} from 'lucide-react';
import { rates, totals } from './simulation.ts';
import type { Playback } from './usePlayback.ts';
import type { RouteMode, RouteResult } from '../shared.ts';

export const km = (n: number) => (n / 1000).toFixed(2) + ' km';
export const money = (n: number) => '₹' + n.toFixed(2);
const pad = (n: number) => String(n).padStart(2, '0');
export const eta = (minutes: number) => {
  const t = Math.round(minutes);
  return (
    pad(Math.floor(t / 60) % 24) +
    ':' +
    pad(t % 60) +
    (t >= 1440 ? ' +' + Math.floor(t / 1440) + 'd' : '')
  );
};
function duration(seconds: number) {
  const s = Math.round(seconds);
  return (
    (s >= 3600 ? Math.floor(s / 3600) + 'h ' : '') +
    (Math.floor(s / 60) % 60) +
    'm ' +
    pad(s % 60) +
    's'
  );
}
const names = { optimized: 'Optimized', original: 'Original' };
interface PanelProps {
  playback: Playback;
  result: RouteResult;
  startMinutes: number;
  compact: boolean;
  collapse: () => void;
}
function Comparison({ result, playback }: Pick<PanelProps, 'result' | 'playback'>) {
  const { trip, drops } = playback.timeline!;
  const a = totals(result.original.meters, drops, trip);
  const b = totals(result.optimized.meters, drops, trip);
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
        <TrendingDown /> {savings.toFixed(1)}% shorter <span>{money(a.cost - b.cost)} saved</span>
      </div>
      <button className="primary replay" onClick={() => playback.start('original', true)}>
        <RotateCcw /> Replay both
      </button>
    </>
  );
}
export default function SimulationPanel({
  playback,
  result,
  startMinutes,
  compact,
  collapse,
}: PanelProps) {
  const { player, frame, timeline, start, toggle, setRate } = playback;
  if (!timeline || !timeline.drops) return null;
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
        : frame?.serving
          ? 'At stop'
          : 'Live';
  const title = compare ? 'Trip comparison' : ready ? 'Route simulation' : names[mode] + ' route';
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
        <Comparison result={result} playback={playback} />
      ) : (
        <>
          {auto && (
            <div className="sequence">Auto Compare · Run {mode === 'original' ? 1 : 2} of 2</div>
          )}
          {leg && (
            <div className="next">
              <div>
                <small>
                  {frame?.serving ? 'Delivering at' : ready ? 'First stop' : 'Next stop'}
                </small>
                <strong>{leg.stop ? trip.stops[leg.stop].name : 'Return to hub'}</strong>
              </div>
              <div>
                <small>{frame?.serving ? 'Service left' : 'ETA'}</small>
                <strong>
                  {frame?.serving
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
          <div className="progressLabel">
            <span>
              {frame?.delivered ?? 0} of {drops} delivered
            </span>
            <b>{done ? 100 : Math.floor(progress * 100)}%</b>
          </div>
          <progress aria-label="Trip progress" max={1} value={progress} />
          {done ? (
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
        </>
      )}
    </section>
  );
}
