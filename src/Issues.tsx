import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Ban,
  Check,
  ChevronRight,
  Clock3,
  MapPin,
  TrafficCone,
  Truck,
  Wrench,
} from 'lucide-react';
import { roadName, upcomingRoads, type Snapshot } from './dispatch.ts';
import { currentConditions, type Issue } from './incidents.ts';
import { TrafficEditor, type Selection } from './EventForm.tsx';
import { conditions, kg, mileage, type Assignment, type Vehicle } from './manifest.ts';
import { clock, km } from './format.ts';
import type { Frame } from './simulation.ts';

const choices = [
  ['block', 'Road blocked', 'Avoid a section and reroute remaining stops.', Ban],
  ['traffic', 'Traffic conditions', 'Adjust one road or the rest of the trip.', TrafficCone],
  ['condition', 'Vehicle condition', 'Update the mileage estimate.', Truck],
  ['repair', 'Vehicle breakdown', 'Stop here and start a repair.', Wrench],
] as const;

function Condition({
  value,
  change,
  repair = false,
}: {
  value: Vehicle['condition'];
  change: (v: Vehicle['condition']) => void;
  repair?: boolean;
}) {
  return (
    <label>
      {repair ? 'Condition after repair' : 'Vehicle condition'}
      <select value={value} onChange={(e) => change(e.target.value as Vehicle['condition'])}>
        {Object.entries(conditions).map(([key, factor]) => (
          <option key={key} value={key}>
            {key} · {Math.round(factor * 100)}% mileage
          </option>
        ))}
      </select>
    </label>
  );
}
type Actions = { job: Assignment; busy: boolean; apply: (issue: Issue) => void };
export function RepairDialog({
  job,
  frame,
  downtime,
  busy,
  apply,
}: Actions & { frame: Frame; downtime: number }) {
  const [condition, set] = useState(currentConditions(job).condition);
  return (
    <div className="eventForm">
      <div className="repairStatus">
        <Wrench />
        <div>
          <strong>Vehicle stopped</strong>
          <small>Repair time · 1×</small>
        </div>
        <b role="timer">{clock(downtime)}</b>
      </div>
      <dl className="tripReport">
        <div>
          <dt>Trip clock</dt>
          <dd data-clock="repair">{clock(frame.elapsed)}</dd>
        </div>
        <div>
          <dt>Distance covered</dt>
          <dd>{km(frame.distance)}</dd>
        </div>
        <div>
          <dt>Fuel used</dt>
          <dd>{frame.liters.toFixed(3)} L</dd>
        </div>
        <div>
          <dt>On board</dt>
          <dd>{kg(frame.load)}</dd>
        </div>
      </dl>
      <p>Only the clock is running. Closing this window keeps the vehicle stopped.</p>
      <Condition value={condition} change={set} repair />
      <button
        className="primary planAction"
        disabled={busy}
        onClick={() => apply({ kind: 'ready', condition })}
      >
        <Check />
        Ready to continue
      </button>
    </div>
  );
}

export function IssueForm({
  job,
  snapshot,
  selected,
  pick,
  busy,
  apply,
  resetError,
}: Actions & {
  snapshot: Snapshot;
  selected?: Selection;
  pick: (s: Selection) => void;
  resetError: () => void;
}) {
  const { frame, geo, timeline } = snapshot;
  const status = currentConditions(job);
  const [condition, setCondition] = useState(status.condition);
  const [kind, setKind] = useState<Issue['kind'] | undefined>(selected?.kind);
  const choicesAhead = useMemo(() => upcomingRoads(snapshot), [timeline, frame.visited]);
  const [section, choose] = useState(selected?.road);
  const road = section ?? choicesAhead[0]?.road;
  const choice = choices.find(([k]) => k === kind);
  if (!choice)
    return (
      <>
        <p className="eventIntro">
          <Clock3 />
          {clock(frame.elapsed)} · {km(frame.distance)} · {frame.trafficLevel} traffic
        </p>
        {job.inaccessible?.length ? (
          <p className="urgent">
            Access needed for {job.inaccessible.map((i) => job.trip.stops[i].name).join(', ')}.
            Reopen a road when it clears to recalculate the route.
          </p>
        ) : null}
        {job.blockedFrom !== frame.visited && (
          <div className="eventList issueList">
            {choices.map(([k, title, help, Icon]) => (
              <button
                key={k}
                disabled={busy || (k === 'block' && !choicesAhead.length)}
                onClick={() => {
                  resetError();
                  if (k === 'repair') apply({ kind: 'repair' });
                  else setKind(k);
                }}
              >
                <Icon />
                <span>
                  {title}
                  <small>{help}</small>
                </span>
                <ChevronRight />
              </button>
            ))}
          </div>
        )}
        {!!job.disruptions?.length && (
          <div className="roadRules">
            <h3>Road updates</h3>
            {job.disruptions.map((d) => (
              <div key={d.road}>
                <span>
                  {roadName(geo, d.road)}
                  <small>
                    {d.kind === 'block' ? 'Blocked' : d.level + ' traffic'} · Section {d.road + 1}
                  </small>
                </span>
                <button
                  className="outline"
                  disabled={busy}
                  onClick={() => apply({ kind: 'clear', road: d.road })}
                >
                  {d.kind === 'block' ? 'Reopen' : 'Clear'}
                </button>
              </div>
            ))}
          </div>
        )}
        <p className="eventNote">Road reports apply only to this trip.</p>
      </>
    );
  if (kind === 'traffic')
    return (
      <TrafficEditor
        snapshot={snapshot}
        rules={job.disruptions}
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
  const needsRoad = kind === 'block';
  const nextMileage = mileage(
    { ...job.trip, vehicle: { ...job.trip.vehicle!, traffic: frame.trafficLevel, condition } },
    frame.load,
  );
  return (
    <div className="eventForm issueForm">
      <h3>{choice[1]}</h3>
      {needsRoad && (
        <>
          <label>
            Road section
            <select value={road} onChange={(e) => choose(Number(e.target.value))}>
              {choicesAhead.map((r) => (
                <option key={r.road} value={r.road}>
                  {r.name} · {Math.round(r.distance)} m ahead
                </option>
              ))}
            </select>
          </label>
          <button className="outline" onClick={() => pick({ kind: 'block', road })}>
            <MapPin />
            Choose on map
          </button>
        </>
      )}
      {kind === 'condition' && (
        <>
          <Condition value={condition} change={setCondition} />
          <p>
            Estimated mileage at {kg(frame.load)} in {frame.trafficLevel.toLowerCase()} traffic is{' '}
            {nextMileage.toFixed(2)} km/L. Fuel already used stays unchanged.
          </p>
        </>
      )}
      {kind === 'block' && (
        <p>
          After the current segment, RouteX will avoid this section in both directions. You can
          reopen it here.
        </p>
      )}
      <div className="foot">
        <button
          disabled={busy}
          onClick={() => {
            resetError();
            setKind(undefined);
          }}
        >
          <ArrowLeft />
          Back
        </button>
        <button
          className="primary"
          disabled={busy || (needsRoad && road === undefined)}
          onClick={() =>
            apply(kind === 'block' ? { kind, road: road! } : { kind: 'condition', condition })
          }
        >
          {busy ? 'Updating…' : kind === 'block' ? 'Block and reroute' : 'Apply update'}
          <ArrowRight />
        </button>
      </div>
    </div>
  );
}
