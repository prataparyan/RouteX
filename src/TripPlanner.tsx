import { useOfferTime, type Deadline } from './Offers.tsx';
import { useState, useEffect, useMemo } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Truck,
  Warehouse,
  Route,
  CircleCheck,
} from 'lucide-react';
import type { StreetData } from '../shared.ts';
import { signature, type TripPlan, type Pool, type TripEstimate, type Batch } from './matching.ts';
import { kg, totalLoad } from './manifest.ts';
import type { Profile } from './useAssignment.ts';
import { duration, km, money } from './format.ts';
import { message } from './utils.ts';

// The preview uses the actual road vertices selected by the solver.
function TripMap({ geo, trip }: { geo: StreetData; trip: TripEstimate }) {
  const xy = useMemo(() => {
    const path = trip.path.map((i) => geo.points[i]);
    const lat = path.map((p) => p[0]),
      lng = path.map((p) => p[1]);
    const x = (Math.min(...lng) + Math.max(...lng)) / 2,
      y = (Math.min(...lat) + Math.max(...lat)) / 2;
    const scale = Math.min(
      420 / (Math.max(...lng) - Math.min(...lng)),
      122 / (Math.max(...lat) - Math.min(...lat)),
      200000,
    );
    return geo.points.map(([a, b]) => [235 + (b - x) * scale, 84 + (y - a) * scale]);
  }, [geo, trip]);
  const line = (ids: number[]) =>
    'M' + ids.map((i) => xy[i].map((x) => x.toFixed(1)).join(',')).join('L');
  const streets = geo.roads.filter(([, ids]) =>
    ids.some((i) => xy[i][0] > -20 && xy[i][0] < 490 && xy[i][1] > -20 && xy[i][1] < 188),
  );
  return (
    <svg
      className="tripMap"
      viewBox="0 0 470 168"
      role="img"
      aria-label="Driving route with numbered stops and warehouse"
    >
      <path
        fill="none"
        stroke="var(--paper)"
        strokeWidth="3"
        d={streets.map(([, ids]) => line(ids)).join(' ')}
      />
      <path
        d={line(trip.path)}
        stroke="var(--blue)"
        fill="none"
        strokeLinejoin="round"
        strokeWidth="4.5"
      />
      {[trip.path[0], ...trip.pins].map((v, i) => (
        <g key={i} transform={'translate(' + xy[v].join(',') + ')'}>
          <circle
            r={11.5}
            stroke="var(--paper)"
            strokeWidth="2"
            fill={i ? 'var(--blue)' : 'var(--ink)'}
          />
          <text
            textAnchor="middle"
            y="4.3"
            fontSize="12"
            fontWeight="700"
            fill={i ? 'white' : 'var(--paper)'}
          >
            {i || 'H'}
          </text>
        </g>
      ))}
    </svg>
  );
}

function summary(rows: { meters: number; seconds: number; cost: number }[]) {
  return (
    <div className="planTotals">
      <span>
        <small>Distance</small>
        <b>{km(rows.reduce((s, r) => s + r.meters, 0))}</b>
      </span>
      <span>
        <small>Est. time</small>
        <b>{duration(rows.reduce((s, r) => s + r.seconds, 0))}</b>
      </span>
      <span>
        <small>Est. fuel cost</small>
        <b>{money(rows.reduce((s, r) => s + r.cost, 0))}</b>
      </span>
    </div>
  );
}

export function RiderSummary({ batches }: { batches: Batch[] }) {
  const completed = batches.filter((b) => b.totals);
  if (completed.length < 2) return null;
  return (
    <details className="riderHistory" open>
      <summary>
        All {completed.length} completed trips in this pool <ChevronDown />
      </summary>
      {summary(completed.map((b) => b.totals!))}
      {completed.map((b, i) => (
        <div key={b.id}>
          <strong>
            Trip {i + 1} · {kg(totalLoad(b.trip.stops))}
          </strong>
          <span>
            {km(b.totals!.meters)} · {b.totals!.liters.toFixed(2)} L
          </span>
          <small>
            {b.confirmed.length} delivered · {b.ids.length - b.confirmed.length} returned ·{' '}
            {b.rounds?.length ?? 0} retry rounds
          </small>
        </div>
      ))}
    </details>
  );
}

export function TripPlanner({
  pool,
  rider,
  remaining,
  geo,
  accept,
  changeVehicle,
  busy,
  firstTrip,
  deadline,
}: {
  firstTrip: number;
  deadline: Deadline;
  pool: Pool;
  rider: Profile;
  remaining: number[];
  geo: StreetData;
  accept: (plan: TripPlan) => void;
  changeVehicle: () => void;
  busy: boolean;
}) {
  const { expired, display } = useOfferTime(deadline);
  const basis = signature(remaining);
  const [answer, set] = useState<{ body: string; plan?: TripPlan; error?: string }>();
  const [revision, retry] = useState(0);
  const [expanded, expand] = useState<number>();

  const { key, ...profile } = rider;
  const body = JSON.stringify({
    pool: pool.id,
    basis,
    rider: profile,
    offerId: deadline.ticket?.offerId,
  });
  useEffect(() => {
    const controller = new AbortController();
    set(undefined);
    expand(undefined);
    async function load() {
      try {
        const res = await fetch('/api/trips', {
          method: 'POST',
          headers: { 'X-RouteX-Rider': key, 'Content-Type': 'application/json' },
          body,
          signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok) throw Error(data.error ?? 'Unable to calculate trips.');
        if (!controller.signal.aborted) set({ body, plan: data });
      } catch (e) {
        if (!controller.signal.aborted) set({ body, error: message(e) });
      }
    }
    void load();
    return () => controller.abort();
  }, [key, body, revision]);
  if (!answer || answer.body !== body)
    return <p role="status">Checking available packages and road distances…</p>;
  const plan = answer.plan;
  if (!plan)
    return (
      <>
        <p role="alert">{answer.error}</p>
        <button className="outline" onClick={() => retry((n) => n + 1)}>
          Try again
        </button>
      </>
    );
  const { trips, baseline, alternative, skipped } = plan;
  const meters = trips.reduce((s, t) => s + t.meters, 0);
  const saved = baseline.meters - meters;
  const cap = rider.vehicle.availableKg!;
  const packages = trips.reduce((s, t) => s + t.ids.length, 0);
  return (
    <div className="tripPlanner">
      {display}
      <div className="planHeader">
        <Truck />
        <div>
          <strong>
            {rider.vehicle.name} · {kg(cap)} available
          </strong>
          <small>
            {packages} packages · {kg(trips.reduce((s, t) => s + t.weight, 0))} across{' '}
            {trips.length} {trips.length === 1 ? 'trip' : 'trips'}
          </small>
        </div>
        {!!trips.length && <span>{plan.exact ? 'Exact' : 'Heuristic'}</span>}
      </div>
      {!!trips.length && (
        <>
          {summary(trips)}
          {baseline.count > 1 && (
            <div className={'planSavings' + (saved > 0.5 ? ' better' : '')}>
              <Route />
              <span>
                <strong>
                  {baseline.count > trips.length
                    ? baseline.count -
                      trips.length +
                      ' fewer ' +
                      (baseline.count - trips.length === 1 ? 'trip' : 'trips') +
                      ' · '
                    : ''}
                  {Math.abs(saved) < 0.5
                    ? 'Same distance'
                    : km(Math.abs(saved)) +
                      (saved > 0 ? ' shorter' : ' longer') +
                      ' (' +
                      ((Math.abs(saved) * 100) / baseline.meters).toFixed(1) +
                      '%)'}
                </strong>
                <small>
                  One batch at a time · {baseline.count} trips · {km(baseline.meters)}
                </small>
              </span>
            </div>
          )}
          <div className="planList" key={expanded ?? 'all'}>
            {trips.map((trip, i) => (
              <section key={i} hidden={expanded !== undefined && expanded !== i}>
                <button
                  aria-expanded={expanded === i}
                  onClick={() => expand(expanded === i ? undefined : i)}
                >
                  <span className="tripNumber">{i + firstTrip}</span>
                  <span>
                    <strong>Trip {i + firstTrip}</strong>
                    <small>
                      {trip.ids.length} {trip.ids.length === 1 ? 'package' : 'packages'} ·{' '}
                      {kg(trip.weight)}
                    </small>
                  </span>
                  <span>
                    <strong>{km(trip.meters)}</strong>
                    <small>{duration(trip.seconds)}</small>
                  </span>
                  <ChevronDown />
                </button>
                {expanded === i && (
                  <div className="tripPath">
                    <TripMap geo={geo} trip={trip} />
                    <small>
                      <Warehouse /> {pool.trip.stops[0].name} ·{' '}
                      {trip.loop ? 'Round trip' : 'One way'}
                    </small>
                    {trip.order.map((id, k) => (
                      <div key={id}>
                        <span>{k + 1}</span>
                        {pool.trip.stops[id].name}
                        <b>{kg(pool.trip.stops[id].weight_kg!)}</b>
                      </div>
                    ))}
                    <small>
                      Capacity used {Math.round((trip.weight / cap) * 100)}% ·{' '}
                      {trip.liters.toFixed(2)} L · {money(trip.cost)}
                    </small>
                  </div>
                )}
              </section>
            ))}
          </div>
        </>
      )}
      {expanded === undefined && !!skipped.length && (
        <details className="tooHeavy">
          <summary>
            {skipped.length} over capacity · left for a larger vehicle <ChevronDown />
          </summary>
          {skipped.map((i) => (
            <div key={i}>
              {pool.trip.stops[i].name} · {kg(pool.trip.stops[i].weight_kg!)}
            </div>
          ))}
        </details>
      )}
      {!remaining.length && <p>Other riders have claimed the remaining packages.</p>}
      {expanded === undefined && alternative && (
        <details className="compareVehicle">
          <summary>
            Compare with a {alternative.name.toLowerCase()}
            <ChevronDown />
          </summary>
          <small>
            All {alternative.count} packages · one trip · {kg(alternative.capacity)} capacity. Same
            traffic, speed and fuel price with preset mileage.
          </small>
          {summary([alternative])}
          <button onClick={changeVehicle} disabled={busy}>
            Change vehicle <ArrowRight />
          </button>
        </details>
      )}
      {expanded !== undefined ? (
        <button className="outline planAction" onClick={() => expand(undefined)}>
          <ArrowLeft />
          Back to trip plan
        </button>
      ) : (
        !!trips.length && (
          <div className="tripFooter">
            <small>
              <CircleCheck />
              {trips.length > 1
                ? 'Accepting reserves one trip. Other riders can claim later packages. Review the updated plan after each return.'
                : 'Accepting reserves this batch for you.'}
            </small>
            <button
              className="primary planAction"
              disabled={busy || expired}
              onClick={() => accept(plan)}
            >
              {busy ? 'Checking availability…' : 'Accept trip ' + firstTrip}
              <ArrowRight />
            </button>
          </div>
        )
      )}
    </div>
  );
}
