import { lazy, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Ban,
  ChevronRight,
  Clock3,
  MousePointer2,
  PackageX,
  TrafficCone,
  Wrench,
  Zap,
} from 'lucide-react';
import {
  pending,
  upcomingRoads,
  type Snapshot,
  type Incident,
  type Scenario,
  type Change,
} from './dispatch.ts';
import type { traffic } from './manifest.ts';

import { eta } from './format.ts';
export const TrafficEditor = lazy(() => import('./TrafficEditor.tsx'));
export type Selection = { kind: 'block' | 'traffic'; road?: number; level?: keyof typeof traffic };
export interface EventInput {
  snapshot: Snapshot;
  selected?: Selection;
  start: number;
  busy: boolean;
  apply: (event: Incident) => void;
  pick: (selection: Selection) => void;
  resetError: () => void;
}
const choices = [
  ['priority', 'Prioritize a customer', 'Deliver an existing package sooner.', Zap],
  ['cancel', 'Cancel delivery', 'Remove a pending stop from this trip.', PackageX],
  ['block', 'Block a road', 'Close a road section in both directions.', Ban],
  ['traffic', 'Update traffic', 'Add, reduce or clear congestion.', TrafficCone],
  ['repair', 'Vehicle breakdown', 'Stop the vehicle for a timed repair.', Wrench],
] as const;

export function EventForm({
  snapshot,
  selected,
  start,
  busy,
  apply,
  pick,
  resetError,
}: EventInput) {
  const [kind, setKind] = useState<Incident['kind'] | undefined>(selected?.kind);
  const queue = pending(snapshot);
  const roads = useMemo(() => upcomingRoads(snapshot), [snapshot]);
  const choice = choices.find((c) => c[0] === kind);
  const [which, select] = useState(0);
  const customer = queue[which];
  const { frame } = snapshot;
  if (kind === 'traffic')
    return (
      <TrafficEditor
        preview
        snapshot={snapshot}
        selected={selected}
        busy={busy}
        pick={pick}
        resetError={resetError}
        apply={apply}
        back={() => {
          setKind(undefined);
          resetError();
        }}
      />
    );
  if (!choice)
    return (
      <>
        <p className="eventIntro">
          <Clock3 />
          {eta(start + frame.elapsed / 60)} · {frame.delivered} delivered · Simulation paused
        </p>
        <div className="eventList">
          {choices.map(([key, label, help, Icon]) => {
            const disabled =
              (key === 'priority' || key === 'cancel') && !queue.length
                ? 'No pending deliveries'
                : key === 'block' && !roads.length
                  ? 'No eligible roads ahead'
                  : '';
            return (
              <button
                key={key}
                disabled={!!disabled}
                onClick={() => {
                  resetError();
                  select(0);
                  setKind(key);
                }}
              >
                <Icon />
                <span>
                  {label}
                  <small>{disabled || help}</small>
                </span>
                <ChevronRight />
              </button>
            );
          })}
        </div>
        <p className="eventNote">
          Events affect this run only. Starting a new run restores your saved plan.
        </p>
      </>
    );
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    if (kind === 'cancel' || kind === 'priority') apply({ kind, stop: customer.stop });
    if (kind === 'block') apply({ kind, road: Number(data.get('road')) });
    if (kind === 'repair') apply({ kind, minutes: Number(data.get('minutes')) });
  }
  const Icon = choice[3];
  return (
    <form className="eventForm" onSubmit={submit}>
      <h3>
        <Icon />
        {choice[1]}
      </h3>
      {(kind === 'priority' || kind === 'cancel') && (
        <>
          <label>
            Pending delivery
            <select
              value={which}
              onChange={(e) => {
                select(Number(e.target.value));
                resetError();
              }}
            >
              {queue.map(({ stop, eta: arrival }, i) => (
                <option key={i} value={i}>
                  {frame.delivered + Number(frame.serving) + i + 1}. {stop.name} ·{' '}
                  {eta(start + arrival / 60)}
                </option>
              ))}
            </select>
          </label>
          <p>
            {kind === 'priority'
              ? 'The driver will visit this customer next, ahead of other requests. Any handover in progress will finish first.'
              : 'The driver will skip this stop. Its package stays on board until the vehicle returns to the depot.'}
          </p>
        </>
      )}
      {kind === 'block' && (
        <>
          <label>
            Upcoming road section
            <select name="road" defaultValue={selected?.road} onChange={resetError}>
              {roads.map((r) => (
                <option key={r.road} value={r.road}>
                  {r.name} · {Math.round(r.distance)} m ahead
                </option>
              ))}
            </select>
          </label>
          <button className="outline" type="button" onClick={() => pick({ kind })}>
            <MousePointer2 />
            Choose on map
          </button>
          <p>
            Both directions will close on this section. The vehicle finishes its current segment
            before it can turn.
          </p>
        </>
      )}
      {kind === 'repair' && (
        <>
          <label>
            Repair time (minutes)
            <input name="minutes" required type="number" min={1} max={180} defaultValue={10} />
          </label>
          <p>
            The trip clock keeps running while the vehicle waits. No fuel is charged during the
            repair.
          </p>
        </>
      )}
      <div className="foot">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setKind(undefined);
            resetError();
          }}
        >
          <ArrowLeft />
          Back
        </button>
        <button className="primary" disabled={busy}>
          {busy ? 'Replanning…' : 'Apply event'} <ArrowRight />
        </button>
      </div>
    </form>
  );
}
export function timeDelta(value: number) {
  const s = Math.round(Math.abs(value));
  const sign = s ? (value < 0 ? '−' : '+') : '';
  if (s >= 3600) return sign + Math.floor(s / 3600) + 'h ' + (Math.floor(s / 60) % 60) + 'm';
  return sign + (s >= 60 ? Math.floor(s / 60) + 'm ' : '') + (s % 60) + 's';
}
export function changeSummary(c: Change, start: number) {
  if (c.eta !== undefined)
    return (
      (c.previousETA !== undefined
        ? 'ETA ' + eta(start + c.previousETA / 60) + ' → '
        : 'New ETA ') + eta(start + c.eta / 60)
    );
  return 'Trip time ' + timeDelta(c.seconds);
}
export function EventHistory({ scenario, start }: { scenario: Scenario; start: number }) {
  return (
    <>
      <p>
        Each change is measured against the plan just before the event. Restarting restores the
        saved trip.
      </p>
      <div className="history">
        {scenario.changes.map((c, i) => (
          <article key={i}>
            <small>{eta(start + c.at / 60)}</small>
            <strong>{c.title}</strong>
            {c.eta !== undefined && <p>{changeSummary(c, start)}</p>}
            <div>
              Trip time {timeDelta(c.seconds)} · {c.meters > 0.5 ? '+' : ''}
              {Math.round(c.meters)} m
            </div>
          </article>
        ))}
      </div>
    </>
  );
}
