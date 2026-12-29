import { IncidentBoard } from './IncidentHistory.tsx';
import { complete } from './manifest.ts';
import { repairOf } from './incidents.ts';
import type { Batch } from './matching.ts';
import { useState, useEffect } from 'react';
import { ArrowRight, Clock3, Timer, Truck, PackageOpen, Radio, CheckCircle2 } from 'lucide-react';
import { kg } from './manifest.ts';
import type { DispatchSummary, Ticket } from './matching.ts';

function useTime(offset: number, enabled: boolean) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => tick((t) => t + 1), 250);
    return () => clearInterval(timer);
  }, [enabled]);
  return Date.now() + offset;
}
const left = (end: number, t: number) => Math.max(0, Math.ceil((end - t) / 1000));
function mmss(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map((i) => String(i).padStart(2, '0')).join(':');
}

export interface Deadline {
  ticket?: Ticket;
  offset: number;
  warning: number;
}
export function useOfferTime({ ticket, offset, warning }: Deadline) {
  const now = useTime(offset, !!ticket);
  const seconds = ticket ? left(ticket.expiresAt, now) : 0;
  const expired = seconds === 0;
  const display = ticket && (
    <div className={'offerTime' + (seconds <= warning ? ' ending' : '')}>
      <Timer />
      <span>{expired ? 'Offer expired' : 'Offer expires in'}</span>
      <strong role="timer" aria-live="off">
        {mmss(seconds)}
      </strong>
      <div className="timeTrack">
        <div
          style={{
            width:
              Math.max(
                0,
                Math.min(
                  100,
                  ((ticket.expiresAt - now) * 100) / (ticket.expiresAt - ticket.createdAt),
                ),
              ) + '%',
          }}
        />
      </div>
    </div>
  );
  return { expired, display };
}
export function NextOffer({
  deadline,
  review,
  planned,
}: {
  deadline: Deadline;
  review: () => void;
  planned: boolean;
}) {
  const { display, expired } = useOfferTime(deadline);
  return (
    display && (
      <section className="nextOffer">
        {display}
        <button disabled={expired} className="outline" onClick={review}>
          {planned ? 'Review remaining trips' : 'Review new offer'} <ArrowRight />
        </button>
      </section>
    )
  );
}

export function DispatchBoard({
  data,
  offset,
  batches,
}: {
  data: DispatchSummary;
  offset: number;
  batches: Batch[];
}) {
  const { riders, unmatched } = data;
  const pending = riders.filter((r) => r.status === 'Offered').length;
  const affected = batches.filter((b) => b.incidents?.length && !complete(b));
  const now = useTime(offset, pending > 0 || affected.some((b) => repairOf(b)));
  const active = riders.filter((r) =>
    ['On route', 'Reserved', 'In repair', 'Awaiting access'].includes(r.status),
  ).length;
  const ready = riders.filter((r) => r.status === 'Available').length;
  const online = riders.filter((r) => r.online && r.status !== 'Inactive').length;
  const rank = {
    'In repair': -1,
    'Awaiting access': -1,
    Offered: 0,
    'On route': 1,
    Reserved: 2,
    Available: 3,
    Inactive: 4,
  };
  const sorted = riders
    .slice()
    .sort((a, b) => rank[a.status] - rank[b.status] || (a.expiresAt ?? 0) - (b.expiresAt ?? 0));
  return (
    <section className="dispatchBoard">
      <div className="boardIntro">
        <Radio />
        {online} online · {ready} available
      </div>
      <div className="boardFigures">
        <div>
          <Timer />
          <b>{pending}</b>
          <span>Pending offers</span>
        </div>
        <div>
          <Truck />
          <b>{active}</b>
          <span>Active batches</span>
        </div>
        <div>
          <PackageOpen />
          <b>{unmatched.length}</b>
          <span>Unmatched</span>
        </div>
      </div>
      <IncidentBoard batches={affected} now={now} />
      <h3>Rider activity</h3>
      {!sorted.length && <p>Waiting for riders to go online.</p>}
      {sorted.map((r, i) => {
        const secs = r.expiresAt ? left(r.expiresAt, now) : 0;
        return (
          <div className="rosterRow" key={i}>
            <span className="riderInitial" aria-hidden>
              {r.name.charAt(0).toUpperCase()}
            </span>
            <div>
              <strong>{r.name}</strong>
              <small>
                {r.vehicle} ·{' '}
                {r.weight !== undefined
                  ? kg(r.weight) + ' / ' + kg(r.capacity)
                  : kg(r.capacity) + ' free'}
              </small>
            </div>
            <div className="rosterRight">
              <span data-status={r.status}>{r.status}</span>
              {r.expiresAt ? (
                <small className={secs <= data.warningSeconds ? 'urgentTime' : ''}>
                  <Clock3 />
                  {secs ? mmss(secs) : 'Refreshing'}
                </small>
              ) : !r.online ? (
                <small>Offline</small>
              ) : r.count ? (
                <small>
                  {r.count} {r.count === 1 ? 'package' : 'packages'}
                </small>
              ) : null}
            </div>
          </div>
        );
      })}
      {unmatched.length ? (
        <>
          <h3>Awaiting a match</h3>
          {unmatched.map((b, i) => (
            <div className="unmatched" key={i}>
              <PackageOpen />
              <div>
                <strong>{b.area}</strong>
                <small>
                  {b.count} {b.count === 1 ? 'package' : 'packages'}
                </small>
              </div>
              <b>{kg(b.weight)}</b>
            </div>
          ))}
        </>
      ) : (
        <div className="allCovered">
          <CheckCircle2 />
          No batches waiting for a match
        </div>
      )}
    </section>
  );
}
