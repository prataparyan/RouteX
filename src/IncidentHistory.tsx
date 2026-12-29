import { repairOf, repairTime, runStatus } from './incidents.ts';
import { timeDelta } from './EventForm.tsx';
import type { Assignment } from './manifest.ts';
import { clock, km, money } from './format.ts';
import type { Timeline } from './simulation.ts';
import type { Batch } from './matching.ts';
import './issues.css';

const reroutes = (b: Assignment) =>
  b.incidents?.filter((e) => ['block', 'traffic', 'clear'].includes(e.kind)).length ?? 0;
export function IncidentHistory({ job }: { job: Assignment }) {
  return (
    <div className="history incidentHistory">
      {job.incidents
        ?.slice()
        .reverse()
        .map((e, i) => (
          <article key={i}>
            <small>{clock(e.at)}</small>
            <strong>{e.title}</strong>
            <div>
              {km(e.distance)} covered · {e.liters.toFixed(3)} L used
            </div>
            {e.onHold ? (
              <p>Waiting for road access</p>
            ) : e.repair ? (
              <p>Repair time {clock(e.repair.duration)}</p>
            ) : (
              e.kind !== 'repair' &&
              e.kind !== 'condition' && (
                <p>
                  Trip time {timeDelta(e.seconds)} · {e.meters > 0.5 ? '+' : ''}
                  {Math.round(e.meters)} m
                </p>
              )
            )}
          </article>
        ))}
    </div>
  );
}

export function IncidentReport({
  job,
  planned,
  actual,
}: {
  job: Assignment;
  planned: Timeline;
  actual: Timeline;
}) {
  const estimate = job.departurePlan ?? planned;
  return (
    <>
      <h3>Departure plan vs. actual</h3>
      <dl className="tripReport">
        <div>
          <dt>Distance</dt>
          <dd>
            {km(estimate.distance)} → {km(actual.distance)}
          </dd>
        </div>
        <div>
          <dt>Trip time</dt>
          <dd>
            {clock(estimate.seconds)} → {clock(actual.seconds)}
          </dd>
        </div>
        <div>
          <dt>Distance change</dt>
          <dd>
            {actual.distance - estimate.distance > 0.5 ? '+' : ''}
            {Math.round(actual.distance - estimate.distance)} m
          </dd>
        </div>
        <div>
          <dt>Time change</dt>
          <dd>{timeDelta(actual.seconds - estimate.seconds)}</dd>
        </div>
        <div>
          <dt>Fuel cost</dt>
          <dd>
            {money(estimate.cost)} → {money(actual.cost)}
          </dd>
        </div>
        <div>
          <dt>Road closures</dt>
          <dd>{job.incidents?.filter((e) => e.kind === 'block').length}</dd>
        </div>
        <div>
          <dt>Breakdowns</dt>
          <dd>{job.incidents?.filter((e) => e.kind === 'repair').length}</dd>
        </div>
        <div>
          <dt>Route recalculations</dt>
          <dd>{reroutes(job)}</dd>
        </div>
      </dl>
      <p className="eventNote">
        The departure plan uses the scheduled time per stop. Actual time includes customer waits,
        route reviews and repairs.
      </p>
      <h3>Incident history</h3>
      <IncidentHistory job={job} />
    </>
  );
}
export function IncidentBoard({ batches, now }: { batches: Batch[]; now: number }) {
  if (!batches.length) return null;
  return (
    <section className="incidentBoard">
      <h3>Trip incidents</h3>
      {batches.map((b) => {
        const repair = repairOf(b);
        const last = b.incidents!.at(-1)!;
        const wait = repairTime(repair, now);
        const delta = b.incidents!.reduce((n, e) => n + e.seconds, wait);
        const state = runStatus(b);
        return (
          <details key={b.id}>
            <summary>
              <strong>
                {b.partner} · {b.confirmed.length}/{b.ids.length} delivered
              </strong>
              <b className={state === 'On route' ? '' : 'urgent'}>{state}</b>
              <span>
                {last.title}
                {repair ? ' · ' + clock(wait) : ''}
              </span>
              <small>
                {last.traffic} traffic · {last.condition} condition · {reroutes(b)} reroutes
              </small>
              <small>
                {b.inaccessible?.length
                  ? 'Access needed · ' + b.inaccessible.map((i) => b.trip.stops[i].name).join(', ')
                  : 'Incident impact ' + timeDelta(delta)}{' '}
                · View history
              </small>
            </summary>
            <IncidentHistory job={b} />
          </details>
        );
      })}
    </section>
  );
}
