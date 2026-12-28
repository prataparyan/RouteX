import { RoundReport } from './RoundReview.tsx';
import { useState } from 'react';
import { Check, RotateCcw, Package, PackageX, Warehouse, Clock3, ChevronRight } from 'lucide-react';
import type { Stop } from '../shared.ts';
import { kg } from './manifest.ts';
import { arrivalClock, clock, km, money } from './format.ts';
import { maxAttempts, reasons, stats, stopStatus, type Attempt, type Outcome } from './attempts.ts';
import type { Frame, Timeline } from './simulation.ts';

type Action = Outcome | 'returned';

export function HandOver({
  timeline,
  frame,
  start,
  busy,
  save,
  preview,
}: {
  timeline: Timeline;
  frame: Frame;
  start: number;
  busy: boolean;
  preview: boolean;
  save: (outcome: Action, reason?: string) => void;
}) {
  const [failure, showFailure] = useState(false);
  const [reason, choose] = useState('');
  const { trip, attempts, drops } = timeline;
  const { stop, arrival } = frame.leg!;
  const parcel = trip.stops[stop];
  const attempt = attempts.filter((a) => a.stop === stop).length + 1;
  const failed = attempts.filter((a) => a.outcome === 'failed');
  const queue = stats(attempts, drops);
  const final = attempt === maxAttempts || timeline.rounds.length >= maxAttempts - 1;
  const rank = timeline.packages.indexOf(stop) + 1;
  return (
    <div className="handoverForm">
      <div className="parcelDetails">
        {stop ? <Package /> : <Warehouse />}
        <div>
          <small>
            {stop
              ? 'Package ' + rank + ' of ' + drops + ' · Attempt ' + attempt + ' of ' + maxAttempts
              : 'Warehouse return'}
          </small>
          <h3>{parcel.name}</h3>
        </div>
        {!!stop && <b>{kg(parcel.weight_kg!)}</b>}
      </div>
      <div className="handoverTime">
        <div>
          <small>
            <Clock3 /> Trip clock
          </small>
          <strong data-clock="elapsed">{clock(frame.elapsed)}</strong>
        </div>
        <div>
          <small>Arrived at</small>
          <strong>{arrivalClock(start, arrival)}</strong>
        </div>
        <div>
          <small>On board</small>
          <strong>{kg(frame.load)}</strong>
        </div>
      </div>
      {preview && (
        <small className="previewNote">Simulation only · Warehouse records stay unchanged.</small>
      )}
      {!stop ? (
        <>
          {failed.length ? (
            <>
              <p>Hand these packages back to the warehouse before finishing.</p>
              <ul className="returns">
                {failed.map((a) => (
                  <li key={a.stop}>
                    {trip.stops[a.stop].name} · {kg(trip.stops[a.stop].weight_kg!)}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p>Confirm that you have returned to the warehouse.</p>
          )}
          <button className="primary finishRun" disabled={busy} onClick={() => save('returned')}>
            <Check />
            {failed.length ? 'Confirm warehouse return' : 'Finish trip'}
          </button>
        </>
      ) : failure ? (
        <>
          <label>
            Reason for non-delivery
            <select value={reason} onChange={(e) => choose(e.target.value)} disabled={busy}>
              <option value="">Select a reason</option>
              {reasons.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
          <small>The package stays on board until you return it to the warehouse.</small>
          <div className="foot">
            <button className="outline" disabled={busy} onClick={() => showFailure(false)}>
              Back
            </button>
            <button
              className="primary failButton"
              disabled={busy || !reason}
              onClick={() => save('failed', reason)}
            >
              Confirm failure
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="outcomes">
            <button disabled={busy} className="successAction" onClick={() => save('delivered')}>
              <Check />
              Delivered
            </button>
            {!final && (
              <button disabled={busy} className="retryAction" onClick={() => save('retry')}>
                <RotateCcw />
                Reattempt later
              </button>
            )}
            <button disabled={busy} className="failedAction" onClick={() => showFailure(true)}>
              <PackageX />
              Not delivered
            </button>
          </div>
          <small className="queueHelp">
            {final
              ? 'Final attempt. Return any undelivered package to the warehouse.'
              : queue.pending + queue.queued === 1
                ? 'Last package. You can start the next round when the customer is ready.'
                : 'RouteX will optimize the retry route after this round.'}
          </small>
        </>
      )}
    </div>
  );
}

export function AttemptHistory({
  attempts,
  stops,
  returned = false,
  only,
  order,
}: {
  attempts: Attempt[];
  stops: Stop[];
  returned?: boolean;
  only?: number;
  order?: number[];
}) {
  return (
    <div className="attemptHistory">
      {stops.map((s, id) => {
        if (!id || (only !== undefined && only !== id)) return null;
        const visits = attempts.filter((a) => a.stop === id);
        const status = stopStatus(attempts, id, returned);
        return (
          <details key={id} open={only !== undefined}>
            <summary>
              <ChevronRight />
              <div>
                <strong>{s.name}</strong>
                <small>
                  #{order ? order.indexOf(id) + 1 : id} · {kg(s.weight_kg!)} · {visits.length}{' '}
                  {visits.length === 1 ? 'attempt' : 'attempts'}
                </small>
              </div>
              <b className={'pkgStatus s' + status.replace(' ', '')}>{status}</b>
            </summary>
            {visits.length === 0 && <small>No attempts recorded yet.</small>}
            {visits.map((v, i) => (
              <div className="logEntry" key={i}>
                <strong>
                  {i + 1}.{' '}
                  {
                    {
                      delivered: 'Delivered',
                      retry: 'Reattempt requested',
                      failed: 'Not delivered',
                    }[v.outcome]
                  }
                </strong>
                {v.reason && <div>{v.reason}</div>}
                <small>
                  {v.at ? new Date(v.at).toLocaleString() : 'Earlier trip'} · {clock(v.wait)} at
                  stop
                </small>
              </div>
            ))}
          </details>
        );
      })}
    </div>
  );
}

export function QueueCounts({
  timeline,
  done,
  open,
}: {
  timeline: Timeline;
  done: boolean;
  open: () => void;
}) {
  const { pending, queued, failed } = stats(timeline.attempts, timeline.drops);
  return (
    <button
      className="queueCounts"
      title={done ? 'View trip report' : 'View attempt history'}
      onClick={open}
      aria-label={done ? 'View trip report' : 'View attempt history'}
    >
      {done ? (
        <span>View trip report</span>
      ) : (
        <>
          <span>{pending} pending</span>
          <span>
            {queued} {queued === 1 ? 'retry' : 'retries'}
          </span>
          <span>{failed} to return</span>
        </>
      )}
      <ChevronRight />
    </button>
  );
}

export function TripReport({ timeline, preview }: { timeline: Timeline; preview: boolean }) {
  const { attempts, drops, seconds, returnWait } = timeline;
  const { delivered, first, failed, wait } = stats(attempts, drops);
  const planning = timeline.rounds.reduce((s, r) => s + (r.wait ?? 0), 0);
  const repair = timeline.holds.reduce((total, h) => total + h.duration, 0);
  const rows = [
    ['Delivered', delivered + ' / ' + drops],
    ['First attempt', first],
    ['After reattempt', delivered - first],
    ['Returned to warehouse', failed],
    ['Total attempts', attempts.length],
    ['Driving time', clock(seconds - wait - repair - returnWait - planning)],
    ['Customer waiting', clock(wait)],
    ...(timeline.rounds.length ? [['Route review', clock(planning)]] : []),
    ...(repair ? [['Repairs', clock(repair)]] : []),
    ...(returnWait >= 1 ? [['Depot handover', clock(returnWait)]] : []),
    ['Total trip time', clock(seconds)],
    ['Distance', km(timeline.distance)],
    ['Estimated fuel', timeline.liters.toFixed(2) + ' L'],
    ['Estimated fuel cost', money(timeline.cost)],
  ];
  return (
    <>
      <div className="parcelDetails">
        <Check />
        <div>
          <small>
            {preview ? 'Simulation' : 'Delivery run'} · {timeline.trip.vehicle?.name}
          </small>
          <h3>Delivery success</h3>
        </div>
        <b>{drops ? +((100 * delivered) / drops).toFixed(1) + '%' : '—'}</b>
      </div>
      <dl className="tripReport">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {!!timeline.rounds.length && <RoundReport timeline={timeline} />}
      <h3>Attempt history</h3>
      <AttemptHistory
        attempts={attempts}
        stops={timeline.trip.stops}
        order={timeline.packages}
        returned
      />
    </>
  );
}
