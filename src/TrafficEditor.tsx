import { useState } from 'react';
import { ArrowLeft, ArrowRight, MapPin, TrafficCone } from 'lucide-react';
import { traffic, type Disruption } from '../shared.ts';
import { trafficRoads, type Snapshot } from './dispatch.ts';
import type { Selection } from './EventForm.tsx';
import type { Issue } from './incidents.ts';

type Level = keyof typeof traffic;
export default function TrafficEditor({
  snapshot,
  rules,
  selected,
  pick,
  back,
  resetError,
  busy,
  apply,
  preview = false,
}: {
  snapshot: Snapshot;
  rules?: Disruption[];
  selected?: Selection;
  pick: (s: Selection) => void;
  back: () => void;
  resetError: () => void;
  busy: boolean;
  apply: (event: Extract<Issue, { kind: 'traffic' }>) => void;
  preview?: boolean;
}) {
  const { timeline } = snapshot;
  const background =
    timeline.incidents.at(-1)?.traffic ?? timeline.trip.vehicle?.traffic ?? 'Clear';
  const roads = trafficRoads(snapshot, rules);
  const reported = !!roads[0]?.level;
  const [local, setLocal] = useState(
    !!roads.length && (!!selected || reported || (preview && background === 'Clear')),
  );
  const [id, choose] = useState(selected?.road ?? roads[0]?.road);
  const section = roads.find((r) => r.road === id);
  const current = local ? (section?.level ?? 'Clear') : background;
  const [selection, setLevel] = useState<Level | undefined>(selected?.level);
  const level = selection ?? (current === 'Clear' ? 'Heavy' : current);
  const unchanged = level === current && !(!local && level === 'Clear' && reported);
  const clear = level === 'Clear';
  return (
    <form
      className="eventForm issueForm"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !unchanged && (!local || section))
          apply({ kind: 'traffic', road: local ? id : undefined, level });
      }}
    >
      <h3>
        <TrafficCone />
        {preview ? 'Update traffic' : 'Traffic conditions'}
      </h3>
      <label>
        Apply to
        <select
          value={local ? 'road' : 'trip'}
          onChange={(e) => {
            setLocal(e.target.value === 'road');
            setLevel(undefined);
            resetError();
          }}
        >
          <option value="road" disabled={!roads.length}>
            One road section
          </option>
          <option value="trip">Remaining trip</option>
        </select>
      </label>
      {local && (
        <label>
          Road section
          <select
            name="road"
            value={id}
            onChange={(e) => {
              choose(Number(e.target.value));
              setLevel(undefined);
              resetError();
            }}
          >
            {roads.map((r) => (
              <option key={r.road} value={r.road}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        {preview ? 'Congestion' : 'Traffic level'}
        <select
          name="level"
          value={level}
          onChange={(e) => {
            setLevel(e.target.value as Level);
            resetError();
          }}
        >
          {Object.entries(traffic).map(([k, v]) => (
            <option key={k} value={k}>
              {k} · {Math.round(v.speed * 100)}% speed · {Math.round(v.efficiency * 100)}% mileage
            </option>
          ))}
        </select>
      </label>
      {local && (
        <button
          type="button"
          className="outline"
          onClick={() => pick({ kind: 'traffic', road: id, level: selection })}
        >
          <MapPin />
          Choose on map
        </button>
      )}
      <p>
        {clear
          ? local
            ? background === 'Clear'
              ? 'Removes congestion on this section. Vehicle condition and load still affect mileage.'
              : 'Clearing this section leaves ' +
                background.toLowerCase() +
                ' trip traffic. Choose Remaining trip and Clear for zero traffic.'
            : 'Removes all traffic on the remaining trip. Road closures stay in place.'
          : 'RouteX recalculates the fastest route. The heavier of road and trip traffic applies.'}
      </p>
      <div className="foot">
        <button type="button" disabled={busy} onClick={back}>
          <ArrowLeft />
          Back
        </button>
        <button className="primary" disabled={busy || unchanged || (local && !section)}>
          {busy ? 'Replanning…' : preview ? 'Apply event' : 'Apply update'}
          <ArrowRight />
        </button>
      </div>
    </form>
  );
}
