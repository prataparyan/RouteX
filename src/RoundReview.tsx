import { ArrowRight, Clock3, Route } from 'lucide-react';
import { clock, duration, km } from './format.ts';
import { kg } from './manifest.ts';
import { roundBreakdown, type Frame, type Timeline } from './simulation.ts';
import type { RetryRound } from './rounds.ts';

const meters = (m: number) => (m < 1000 ? Math.round(m) + ' m' : km(m));

function comparison(round: RetryRound) {
  const diff = round.fifoMeters - round.meters;
  const time = round.fifoSeconds - round.seconds;
  const distance =
    Math.abs(diff) < 0.5
      ? 'Same distance'
      : meters(Math.abs(diff)) + (diff > 0 ? ' shorter' : ' longer');
  const speed =
    Math.abs(time) < 0.5
      ? 'same drive time'
      : duration(Math.abs(time)).replace(/^0m 0?/, '') + (time > 0 ? ' faster' : ' slower');
  return distance + ' · ' + speed;
}

export function RoundReview({
  timeline,
  frame,
  round,
  start,
  busy,
  preview,
}: {
  timeline: Timeline;
  frame: Frame;
  round: RetryRound;
  start: () => void;
  busy: boolean;
  preview: boolean;
}) {
  const { trip, legs, rounds } = timeline;
  const previous = legs[round.from - 1];
  const sequence = legs.slice(round.from, Math.min(timeline.blockedFrom, round.from + round.count));
  const n = rounds.length + 1;
  const saving =
    round.fifoMeters > 0 ? (100 * (round.fifoMeters - round.meters)) / round.fifoMeters : 0;
  return (
    <section className="roundReview">
      <div className="parcelDetails">
        <Route />
        <div>
          <small>
            {preview ? 'Preview · ' : ''}Round {n - 1} complete · {frame.delivered} of{' '}
            {timeline.drops} delivered
          </small>
          <h3>
            {round.count} {round.count === 1 ? 'reattempt' : 'reattempts'} · {kg(frame.load)} on
            board
          </h3>
        </div>
      </div>
      <div className="roundClock">
        <Clock3 /> Trip clock <strong data-clock="elapsed">{clock(frame.elapsed)}</strong>
      </div>
      {Number.isFinite(timeline.blockedFrom) && (
        <p className="urgent">
          This comparison covers reachable stops only. Reopen blocked roads to finish the trip.
        </p>
      )}
      <table aria-label="Reattempt routes">
        <thead>
          <tr>
            <th>Route</th>
            <th>Distance</th>
            <th>Drive time</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th>FIFO</th>
            <td>{meters(round.fifoMeters)}</td>
            <td>{duration(round.fifoSeconds)}</td>
          </tr>
          <tr>
            <th>Optimized</th>
            <td>{meters(round.meters)}</td>
            <td>{duration(round.seconds)}</td>
          </tr>
        </tbody>
      </table>
      <div className="roundImpact">
        <strong>{comparison(round)}</strong>
        {Math.abs(saving) >= 0.05 && (
          <b>
            {Math.abs(saving).toFixed(1)}% {saving > 0 ? 'less' : 'more'} distance
          </b>
        )}
      </div>
      <h3>Round {n} route</h3>
      <ol className="roundRoute">
        <li>
          <span>From</span>
          {round.split ? 'Current position' : trip.stops[previous.stop].name}
        </li>
        {sequence.map(({ stop }, i) => (
          <li key={stop}>
            <span>{i + 1}</span>
            {trip.stops[stop].name}
          </li>
        ))}
        {trip.loop && !Number.isFinite(timeline.blockedFrom) && (
          <li>
            <span>End</span>
            {trip.stops[0].name}
          </li>
        )}
      </ol>
      <small>
        {round.exact ? 'Dijkstra and Held–Karp' : 'Dijkstra, nearest neighbour and 2-opt'} ·{' '}
        {round.exact ? 'Exact order' : 'Heuristic order'}.{' '}
        {round.avoidImmediate ? 'Another customer comes first to avoid an immediate retry. ' : ''}
        {round.count === 1 && !sequence[0].costs.length ? 'Start when the customer is ready. ' : ''}
        Drive times exclude handovers.
      </small>
      <button className="primary" disabled={busy} onClick={start}>
        {busy ? 'Starting…' : 'Start reattempt round'}
        <ArrowRight />
      </button>
    </section>
  );
}

export function RoundReport({ timeline }: { timeline: Timeline }) {
  return (
    <section className="roundReport">
      <h3>By round</h3>
      {roundBreakdown(timeline).map((r, i) => (
        <div key={i}>
          <header>
            <strong>Round {i + 1}</strong>
            <span>
              {r.delivered} / {r.attempts} delivered
            </span>
          </header>
          <div>
            {meters(r.distance)} · {r.liters.toFixed(2)} L · {clock(r.seconds)}
          </div>
          {r.plan && <small>Planned vs FIFO · {comparison(r.plan)}</small>}
        </div>
      ))}
    </section>
  );
}
