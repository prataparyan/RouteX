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
import { traffic, kg } from './manifest.ts';
import { eta } from './format.ts';
import type { Point } from '../shared.ts';

export type Selection =
  | { kind: 'block' | 'traffic'; road?: number }
  | { kind: 'new'; point?: Point; name?: string; weight?: string };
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
  ['traffic', 'Introduce traffic', 'Change congestion on a road ahead.', TrafficCone],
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
  const options = roads.filter((r) => kind !== 'traffic' || !r.slowed);
  const choice = choices.find((c) => c[0] === kind);
  const point = selected?.kind === 'new' ? selected.point : undefined;
  const [name, setName] = useState(selected?.kind === 'new' ? (selected.name ?? '') : '');
  const [weight, setWeight] = useState(selected?.kind === 'new' ? (selected.weight ?? '') : '');
  const [which, select] = useState(0);
  const customer = queue[which];
  const { frame, timeline } = snapshot;
  const base = traffic[timeline.trip.vehicle?.traffic ?? 'Clear'];
  const levels = Object.entries(traffic).filter(([, v]) => v.speed < base.speed);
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
                : key === 'traffic' && !levels.length
                  ? 'Already at severe congestion'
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
      apply({
        kind,
        stop: { name: name.trim(), lat: point[0], lng: point[1], weight_kg: Number(weight) },
      });
    if (kind === 'cancel' || kind === 'priority') apply({ kind, stop: customer.stop });
    if (kind === 'block') apply({ kind, road: Number(data.get('road')) });
    if (kind === 'traffic')
      apply({
        kind,
        road: Number(data.get('road')),
        level: data.get('level') as 'Moderate' | 'Heavy' | 'Severe',
      });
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
          <label>
            Package weight (kg)
            <input
              required
              type="number"
              min="0.001"
              step="0.001"
              name="weight_kg"
              value={weight}
              onChange={(e) => {
                setWeight(e.target.value);
                resetError();
              }}
            />
          </label>
          <p>Pickup at the current position · {kg(frame.load)} already on board.</p>
          <button className="outline" type="button" onClick={() => pick({ kind, name, weight })}>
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
          {kind === 'traffic' && (
            <label>
              Congestion
              <select
                name="level"
                defaultValue={levels.some(([k]) => k === 'Heavy') ? 'Heavy' : levels[0]?.[0]}
              >
                {levels.map(([k, v]) => (
                  <option key={k} value={k}>
                    {k} · {v.speed * 100}% speed · {v.efficiency * 100}% mileage
                  </option>
                ))}
              </select>
            </label>
          )}
          <button className="outline" type="button" onClick={() => pick({ kind })}>
            <MousePointer2 />
            Choose on map
          </button>
          <p>
            {kind === 'block'
              ? 'Both directions will close on this section.'
              : 'Traffic reduces speed and mileage only on this section.'}{' '}
            The vehicle finishes its current segment before it can turn.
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
