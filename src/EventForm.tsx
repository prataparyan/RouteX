import { useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Ban,
  ChevronRight,
  Clock3,
  MapPinPlus,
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
import { eta } from './format.ts';
import type { Point } from '../shared.ts';

export type Selection =
  { kind: 'block' | 'traffic'; road?: number } | { kind: 'new'; point?: Point; name?: string };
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
  ['priority', 'Prioritize a customer', 'Move a pending delivery to the front.', Zap],
  ['new', 'Add urgent delivery', 'Choose a new address on the map.', MapPinPlus],
  ['cancel', 'Cancel delivery', 'Remove a pending stop from this trip.', PackageX],
  ['block', 'Block a road', 'Close a road section in both directions.', Ban],
  ['traffic', 'Introduce traffic', 'Slow a road to 25% of normal speed.', TrafficCone],
  ['repair', 'Vehicle breakdown', 'Stop the van for a timed repair.', Wrench],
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
  const options = roads.filter((r) => kind !== 'traffic' || !r.slowed);
  const choice = choices.find((c) => c[0] === kind);
  const point = selected?.kind === 'new' ? selected.point : undefined;
  const [name, setName] = useState(selected?.kind === 'new' ? (selected.name ?? '') : '');
  const [which, select] = useState(0);
  const customer = queue[which];
  const { frame, timeline } = snapshot;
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
                : key === 'new' && timeline.drops >= 50
                  ? 'Delivery limit reached'
                  : (key === 'block' && !roads.length) ||
                      (key === 'traffic' && !roads.some((r) => !r.slowed))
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
    if (kind === 'new' && point)
      apply({ kind, stop: { name: name.trim(), lat: point[0], lng: point[1] } });
    if (kind === 'cancel' || kind === 'priority') apply({ kind, stop: customer.stop });
    if (kind === 'block' || kind === 'traffic') apply({ kind, road: Number(data.get('road')) });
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
              : 'The driver will skip this delivery and replan the remaining stops.'}
          </p>
        </>
      )}
      {kind === 'new' && (
        <>
          <label>
            Customer or stop name
            <input
              name="name"
              required
              maxLength={65}
              value={name}
              placeholder="e.g. Lakeside Pharmacy"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <button className="outline" type="button" onClick={() => pick({ kind, name })}>
            <MousePointer2 />
            {point ? 'Change location' : 'Choose on map'}
          </button>
          <p>
            {point
              ? point.map((n) => n.toFixed(5)).join(', ') + ' · This delivery will be next.'
              : 'Select a point near a connected street.'}
          </p>
        </>
      )}
      {(kind === 'block' || kind === 'traffic') && (
        <>
          <label>
            Upcoming road section
            <select
              name="road"
              defaultValue={selected && selected.kind !== 'new' ? selected.road : undefined}
              onChange={resetError}
            >
              {options.map((r) => (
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
            {kind === 'block'
              ? 'Both directions will close on this section.'
              : 'Traffic will reduce vehicle speed by 75% on this section.'}{' '}
            The van finishes its current segment before it can turn.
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
        <button className="primary" disabled={busy || (kind === 'new' && (!point || !name.trim()))}>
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
