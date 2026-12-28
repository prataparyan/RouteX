import { useState } from 'react';
import { ArrowRight, Zap, Check } from 'lucide-react';
import { currentPass, priorityIds } from './priority.ts';
import { kg, type Assignment } from './manifest.ts';
import { eta } from './format.ts';
import { timeDelta } from './EventForm.tsx';
import type { Playback } from './usePlayback.ts';

export function PriorityForm({
  job,
  playback,
  start,
  busy,
  apply,
}: {
  job: Assignment;
  playback: Playback;
  start: number;
  busy: boolean;
  apply: (stop: number) => void;
}) {
  const frame = playback.frame!;
  const locked = frame.visited + Number(frame.serving);
  const queue = playback.review ? [] : currentPass(job, locked);
  const [target, select] = useState(queue.at(-1));
  const pending = priorityIds(job, locked);
  const shift = frame.serving ? frame.elapsed - frame.leg!.departure : 0;
  const clock = (seconds: number) => eta(start + seconds / 60);
  return (
    <div className="priorityForm">
      {queue.length > 1 && (
        <>
          <p>
            {frame.serving ? 'Finish this handover first. ' : ''}Choose the customer who needs an
            earlier delivery. The latest request goes first, then earlier requests and the remaining
            stops.
          </p>
          <div className="choiceRows" role="group" aria-label="Packages in this round">
            {queue.map((id, i) => {
              const parcel = job.trip.stops[id];
              return (
                <button
                  key={id}
                  disabled={!i || busy}
                  aria-pressed={target === id}
                  onClick={() => select(id)}
                >
                  <span className="tripNumber">{i + 1}</span>
                  <span>
                    <strong>{parcel.name}</strong>
                    <small>
                      {!i ? 'Already next' : pending.includes(id) ? 'Priority' : 'Pending'} ·{' '}
                      {kg(parcel.weight_kg!)}
                    </small>
                  </span>
                  <b>{clock(playback.timeline!.legs[locked + i].arrival + shift)}</b>
                  {target === id ? <Check /> : <span />}
                </button>
              );
            })}
          </div>
          <button
            className="primary planAction"
            disabled={busy || !target || !queue.slice(1).includes(target)}
            onClick={() => apply(target!)}
          >
            <Zap />
            {busy ? 'Replanning…' : 'Deliver next'}
          </button>
        </>
      )}
      {!!job.requests?.length && (
        <section className="priorityHistory">
          <h3>Priority history</h3>
          {job.requests.map((r, i) => (
            <article key={i}>
              <strong>{job.trip.stops[r.stop].name}</strong>
              <span>
                {clock(r.before)} <ArrowRight /> {clock(r.after)}
              </span>
              <small>
                Trip time {timeDelta(r.seconds)} · {Math.round(r.meters) > 0 ? '+' : ''}
                {Math.round(r.meters)} m
              </small>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
