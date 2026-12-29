import { IncidentHistory } from './IncidentHistory.tsx';
import { currentConditions, repairOf, runStatus } from './incidents.ts';
import { useOfferTime, NextOffer, type Deadline } from './Offers.tsx';
import { useState, type FormEvent } from 'react';
import {
  Radio,
  TriangleAlert,
  Wrench,
  Route,
  Zap,
  ArrowRight,
  Check,
  PackageCheck,
  Package,
  Truck,
  Warehouse,
  MapPin,
  Boxes,
  ClipboardCheck,
  Pause,
  Play,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import {
  type Assignment,
  type Vehicle,
  validWeight,
  complete,
  conditions,
  drivingSpeed,
  kg,
  mileage,
  presets,
  remainingLoad,
  history,
  totalLoad,
  traffic,
} from './manifest.ts';
import {
  poolTotals,
  type Pool,
  type MatchStatus,
  type Rider,
  type Offer,
  hasActive,
} from './matching.ts';
import type { Trip } from './utils.ts';
import { QueueCounts, AttemptHistory } from './Handover.tsx';
import { currentPass } from './priority.ts';
import { money, eta, clock, km } from './format.ts';
import { rates, type Rate } from './simulation.ts';
import type { Playback } from './usePlayback.ts';
import type { Frame } from './simulation.ts';

export function Roles({
  partner,
  change,
  disabled,
}: {
  partner: boolean;
  change: (partner: boolean) => void;
  disabled: boolean;
}) {
  return (
    <div className="roles" role="group" aria-label="Workspace">
      <button disabled={disabled} aria-pressed={!partner} onClick={() => change(false)}>
        <Warehouse />
        Warehouse manager
      </button>
      <button disabled={disabled} aria-pressed={partner} onClick={() => change(true)}>
        <Truck />
        Delivery partner
      </button>
    </div>
  );
}

export function WarehousePanel({
  pool,
  missing,
  ready,
  open,
  publish,
  upload,
  details,
  readyRiders,
  dispatch,
  pending,
}: {
  readyRiders: number;
  dispatch: () => void;
  pending: number;
  pool?: Pool | null;
  missing: number;
  ready: boolean;
  open: () => void;
  publish: () => void;
  upload: () => void;
  details: () => void;
}) {
  const summary = pool && poolTotals(pool);
  const live = pool?.batches.filter((b) => !complete(b)) ?? [];
  const repairing = live.filter((b) => !!repairOf(b)).length;
  const affected = live.filter((b) => b.incidents?.length).length;
  return (
    <section className="panel handoff warehousePanel" aria-label="Delivery pool">
      <header>
        <Boxes />
        <h2>Delivery pool</h2>
        <span className="status">
          {summary
            ? summary.total === summary.delivered + summary.returned && !hasActive(pool!)
              ? 'Complete'
              : 'Live'
            : 'Preview'}
        </span>
      </header>
      {summary ? (
        <>
          <div className="loadLine">
            <span>{summary.total} packages</span>
            <b>{kg(totalLoad(pool.trip.stops))} total</b>
          </div>
          <progress
            aria-label="Warehouse progress"
            max={summary.total}
            value={summary.delivered + summary.returned}
          />
          <p>
            {live.length
              ? live.length +
                ' active ' +
                (live.length === 1 ? 'batch' : 'batches') +
                ' · ' +
                summary.available +
                ' unclaimed'
              : summary.available
                ? 'Riders can now request nearby packages.'
                : summary.returned
                  ? summary.returned + ' returned to the warehouse.'
                  : 'Every package has been delivered.'}
          </p>
          <button
            className="activeBatch openDispatch"
            onClick={dispatch}
            aria-label="Dispatch overview"
          >
            <Radio />
            <span>
              <strong>Dispatch overview</strong>
              {affected > 0 && (
                <small className="incidentAlert">
                  {affected} with incidents · {repairing} in repair
                </small>
              )}
              <small>
                {Math.max(0, readyRiders - pending)} available · {pending} pending{' '}
                {pending === 1 ? 'offer' : 'offers'}
              </small>
            </span>
            <ChevronRight />
          </button>
          {pool.batches.length > 0 && (
            <button className="activeBatch" onClick={details}>
              <PackageCheck />
              <span>
                <strong>Batch activity</strong>
                <small>
                  {pool.batches.length} accepted · {summary.delivered} / {summary.total} delivered
                  {summary.returned > 0 && ' · ' + summary.returned + ' returned'}
                </small>
              </span>
              <ChevronRight />
            </button>
          )}
          <button className="primary" onClick={open}>
            <Truck />
            Open rider view <ArrowRight />
          </button>
        </>
      ) : (
        <>
          <p>Upload a weighted CSV. Riders get nearby packages that fit their vehicles.</p>
          {missing > 0 && (
            <p className="error">Add weights to {missing} stops before publishing.</p>
          )}
          <button className="primary" onClick={upload}>
            Upload packages <ArrowRight />
          </button>
          <button className="compareLink" onClick={publish} disabled={!ready}>
            Use displayed packages
          </button>
        </>
      )}
    </section>
  );
}
export function Activity({ pool }: { pool: Pool }) {
  return (
    <div className="batchList">
      {pool.batches.map((b) => (
        <article key={b.id}>
          <h3>
            {b.partner} · {b.trip.vehicle?.name}
          </h3>
          <span>
            {complete(b) ? 'Completed' : runStatus(b)} · {b.confirmed.length}/{b.ids.length}{' '}
            delivered · {kg(remainingLoad(b))} left
          </span>
          {!!b.incidents?.length && (
            <details className="batchIncidents">
              <summary>Incident history</summary>
              <IncidentHistory job={b} />
            </details>
          )}
          <AttemptHistory
            attempts={history(b)}
            stops={b.trip.stops}
            order={b.order}
            returned={b.returned}
          />
        </article>
      ))}
    </div>
  );
}
export function VehicleForm({
  trip,
  rider,
  save,
}: {
  trip: Trip;
  rider?: Rider;
  save: (profile: Rider) => void;
}) {
  const v = rider?.vehicle;
  const [riderName, setRiderName] = useState(rider?.name ?? '');
  const [available, setAvailable] = useState(String(v?.availableKg ?? ''));
  const [type, setType] = useState(v ? (v.capacity === null ? 'custom' : v.name) : '');
  const preset = presets.find((p) => p.name === type);
  const custom = type === 'custom';
  const [name, setName] = useState(v?.capacity === null ? v.name : '');
  const [base, setBase] = useState(rider ? String(rider.efficiency) : '');
  const [threshold, setThreshold] = useState(String(v?.capacity === null ? v.threshold : ''));
  const [loss, setLoss] = useState(String(v?.capacity === null ? v.loss : ''));
  const [condition, setCondition] = useState<Vehicle['condition']>(v?.condition ?? 'Excellent');
  const [level, setLevel] = useState<Vehicle['traffic']>(v?.traffic ?? 'Clear');
  const [speed, setSpeed] = useState(String(rider?.speed ?? trip.speed));
  const vehicle: Vehicle = {
    availableKg: Number(available),
    name: preset?.name ?? name.trim(),
    capacity: preset?.capacity ?? null,
    threshold: preset?.threshold ?? Number(threshold),
    loss: preset?.loss ?? Number(loss),
    condition,
    traffic: level,
  };
  const data = { ...trip, vehicle, speed: Number(speed), efficiency: Number(base) };
  const load = Number(available);
  const error =
    type && available && (!validWeight(load) || (preset && load > preset.capacity))
      ? preset
        ? 'Enter a positive available load up to ' +
          kg(preset.capacity) +
          ' for this ' +
          preset.name.toLowerCase() +
          '.'
        : 'Enter a positive available load in kg.'
      : '';

  const valid =
    type &&
    riderName.trim() &&
    validWeight(load) &&
    !error &&
    (!custom || !!(vehicle.name && threshold && loss)) &&
    Number(base) > 0 &&
    Number(speed) > 0;
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (valid)
      save({
        name: riderName.trim(),
        vehicle,
        speed: data.speed,
        efficiency: data.efficiency,
        price: Number(new FormData(e.currentTarget).get('price')),
      });
  }
  return (
    <form className="eventForm vehicleForm" onSubmit={submit}>
      <label>
        Rider name
        <input
          required
          name="partner"
          maxLength={40}
          value={riderName}
          onChange={(e) => setRiderName(e.target.value)}
          placeholder="Your name"
        />
      </label>
      <label>
        Vehicle
        <select
          name="vehicle"
          required
          value={type}
          onChange={(e) => {
            const choice = e.target.value;
            setType(choice);
            setAvailable(
              String(
                choice === (v?.capacity === null ? 'custom' : v?.name)
                  ? v?.availableKg
                  : (presets.find((p) => p.name === choice)?.capacity ?? ''),
              ),
            );
            setBase(
              choice === (v?.capacity === null ? 'custom' : v?.name)
                ? String(rider?.efficiency)
                : String(presets.find((p) => p.name === choice)?.mileage ?? ''),
            );
          }}
        >
          <option value="" disabled>
            Choose a vehicle
          </option>
          {presets.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name} · {kg(p.capacity)} max
            </option>
          ))}
          <option value="custom">Custom vehicle</option>
        </select>
      </label>
      {type && (
        <label>
          Available capacity (kg)
          <input
            name="availableKg"
            type="number"
            min="0.001"
            step="0.001"
            required
            max={preset?.capacity}
            value={available}
            onChange={(e) => setAvailable(e.target.value)}
            placeholder="Usable load for this trip"
          />
        </label>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {custom && (
        <>
          <label>
            Vehicle name
            <input
              required
              name="customName"
              maxLength={35}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="fields">
            <label>
              Unaffected up to (kg)
              <input
                required
                type="number"
                min={0}
                step="0.001"
                name="threshold"
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
              />
            </label>
            <label>
              Loss per 5 kg (%)
              <input
                required
                type="number"
                min={0}
                max={99.99}
                step="0.01"
                name="loss"
                value={loss}
                onChange={(e) => setLoss(e.target.value)}
              />
            </label>
          </div>
          <small>Set your own available capacity within the vehicle’s actual payload rating.</small>
        </>
      )}
      <div className="fields" hidden={!type || !!error}>
        <label>
          Base mileage (km/L)
          <input
            required
            type="number"
            min={0.01}
            step="0.01"
            name="efficiency"
            value={base}
            onChange={(e) => setBase(e.target.value)}
          />
        </label>
        <label>
          Vehicle condition
          <select
            name="condition"
            value={condition}
            onChange={(e) => setCondition(e.target.value as Vehicle['condition'])}
          >
            {Object.entries(conditions).map(([k, x]) => (
              <option key={k} value={k}>
                {k} · {x * 100}%
              </option>
            ))}
          </select>
        </label>
        <label>
          Traffic
          <select
            name="traffic"
            value={level}
            onChange={(e) => setLevel(e.target.value as Vehicle['traffic'])}
          >
            {Object.keys(traffic).map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <label>
          Base speed (km/h)
          <input
            name="speed"
            required
            type="number"
            min={1}
            max={150}
            step="0.1"
            value={speed}
            onChange={(e) => setSpeed(e.target.value)}
          />
        </label>
        <label className="priceField">
          Fuel price (₹/L)
          <input
            name="price"
            required
            type="number"
            min={0}
            max={1000}
            step="0.01"
            defaultValue={rider?.price ?? trip.price}
          />
        </label>
      </div>
      {valid && (
        <>
          <div className="loadLine">
            <span>At full available load</span>
            <b>
              {mileage(data, load).toFixed(2)} km/L · {drivingSpeed(data).toFixed(1)} km/h
            </b>
          </div>
          <p>
            {level} traffic uses {Math.round(traffic[level].speed * 100)}% speed and{' '}
            {Math.round(traffic[level].efficiency * 100)}% mileage. Above {kg(vehicle.threshold)},
            each full 5 kg reduces mileage by {vehicle.loss}%. Use your observed mileage and check
            the actual payload rating. Presets are estimates.
          </p>
        </>
      )}
      <div className="foot">
        <button className="primary" disabled={!valid}>
          <Check />
          Find my batch
        </button>
      </div>
    </form>
  );
}
export function PartnerPanel({
  profile,
  offer,
  deadline,
  inactive,
  missLimit,
  choose,
  accept,
  reject,
  retry,
  available,
  match,
  toggle,
  plan,
  disabled,
}: {
  profile?: Rider;
  offer?: Offer;
  deadline: Deadline;
  inactive: boolean;
  missLimit: number;
  choose: () => void;
  accept: () => void;
  reject: () => void;
  retry: () => void;
  available: number;
  match?: MatchStatus;
  toggle: () => void;
  plan?: () => void;
  disabled: boolean;
}) {
  const { display, expired } = useOfferTime(deadline);
  const canRetry = match?.canReview;
  const standby = match?.standby && !offer;
  const held = match?.held[0];
  const waiting = !!held && !offer && !available && !standby;
  return (
    <section className="panel handoff fleetPanel" aria-label="Batch matching">
      <header>
        <Package />
        <h2 aria-live="polite">
          {offer
            ? 'Batch offer'
            : waiting
              ? 'One-trip priority'
              : profile
                ? match
                  ? standby
                    ? 'Waiting for an offer'
                    : match.missed
                      ? 'Offer expired'
                      : 'No matching batch'
                  : inactive
                    ? 'Offers paused'
                    : 'Offline'
                : 'Find a batch'}
        </h2>
        {match && <span className="status">Online</span>}
      </header>
      {profile && !match ? (
        <>
          <p>
            {inactive
              ? 'You missed ' +
                missLimit +
                (missLimit === 1 ? ' offer.' : ' offers in a row.') +
                ' Resume when you’re ready to deliver.'
              : profile.vehicle.name +
                ' · ' +
                kg(profile.vehicle.availableKg!) +
                ' available. Go online to receive batch offers.'}
          </p>
          <button className="primary" onClick={toggle}>
            <Radio />
            {inactive ? 'Ready for deliveries' : 'Go online'}
          </button>
        </>
      ) : standby ? (
        <>
          <p>Another rider is reviewing an offer. We’ll check for your next match automatically.</p>
          {canRetry && (
            <button className="outline" onClick={retry}>
              Review rejected batches
            </button>
          )}
        </>
      ) : waiting ? (
        <>
          <div className="heldLoad">
            <Truck />
            <span>
              <strong>
                {held.vehicle} · {kg(held.capacity)} free
              </strong>
              <small>
                {held.ids.length} {held.ids.length === 1 ? 'package' : 'packages'} ·{' '}
                {kg(held.weight)} total
              </small>
            </span>
          </div>
          <p>
            An available rider can take this batch in one trip. We’ll show split trips if all
            eligible riders decline, time out or become unavailable.
          </p>
          {match!.held.length > 1 && (
            <p>
              {match!.held.length === 2
                ? 'One more batch has'
                : match!.held.length - 1 + ' more batches have'}{' '}
              one-trip offers.
            </p>
          )}
          {canRetry && (
            <button className="outline" onClick={retry}>
              {match?.missed ? 'Review missed offers' : 'Review rejected batches'}
            </button>
          )}
          <button className="outline" onClick={choose}>
            Change vehicle
          </button>
        </>
      ) : profile && offer ? (
        <>
          <div className="loadLine">
            <span>
              {offer.ids.length} {offer.ids.length === 1 ? 'package' : 'packages'}
            </span>
            <b>
              {kg(offer.weight)} / {kg(profile.vehicle.availableKg!)}
            </b>
          </div>
          <progress
            max={profile.vehicle.availableKg}
            value={offer.weight}
            aria-label="Capacity used"
          />
          <p className="nearby">
            <MapPin />
            {offer.span
              ? 'Stops within ' + Math.ceil(offer.span) + ' m of a central drop'
              : 'One delivery location'}
          </p>
          {display}
          {!!match?.missed && (
            <small className="missNotice">Previous offer expired. Respond to stay available.</small>
          )}
          {plan ? (
            <button className="routeAction" onClick={plan} disabled={disabled || expired}>
              <Route />
              <span>
                Plan multiple trips<small>Compare routes for {available} available packages</small>
              </span>
              <ChevronRight />
            </button>
          ) : (
            <p>
              {match?.single
                ? 'One trip covers this entire batch.'
                : 'Only you can accept this offer.'}
            </p>
          )}
          <div className="offerActions">
            <button className="outline" disabled={disabled || expired} onClick={reject}>
              Reject
            </button>
            <button className="primary" disabled={disabled || expired} onClick={accept}>
              <Check />
              Accept batch
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            {match?.missed
              ? 'We’ll look for a different match. You can also review missed offers.'
              : canRetry
                ? 'You’ve reviewed the matching batches. Reopen them or choose another vehicle.'
                : !available
                  ? 'No packages are available. Suggestions refresh when the warehouse adds packages or a rider releases a batch.'
                  : !profile
                    ? 'Choose your vehicle and available capacity. RouteX groups nearby deliveries for you.'
                    : 'None of the available packages fit your capacity. Try a larger vehicle or wait for new packages.'}
          </p>
          {plan && (
            <button className="routeAction" onClick={plan}>
              <Route />
              <span>Review trip options</span>
              <ChevronRight />
            </button>
          )}
          {canRetry && profile && (
            <button className="primary" onClick={retry}>
              {match?.missed ? 'Review missed offers' : 'Review rejected batches'}
            </button>
          )}
          <button className={canRetry ? 'compareLink' : 'primary'} onClick={choose}>
            <Truck />
            {profile ? 'Change vehicle' : 'Select vehicle'}
          </button>
        </>
      )}
      {profile && match && (
        <button className="compareLink offlineToggle" onClick={toggle}>
          Go offline
        </button>
      )}
    </section>
  );
}
export function DeliveryPanel({
  job,
  frame,
  playback,
  startMinutes,
  report,
  priority,
  issue,
  moreTrips,
  deadline,
  confirm,
  another,
}: {
  job: Assignment;
  frame: Frame;
  playback: Playback;
  startMinutes: number;
  report: () => void;
  priority: () => void;
  issue: () => void;
  moreTrips: boolean;
  deadline: Deadline;
  confirm: () => void;
  another: () => void;
}) {
  const id = frame.leg?.stop ?? 0;
  const next = job.trip.stops[id];
  const load = frame.load;
  const done = complete(job);
  const { player, waiting, setRate, toggle, review, repair, downtime, stranded } = playback;
  const status = currentConditions(job);
  const canPrioritize =
    !done && !review && currentPass(job, frame.visited + Number(frame.serving)).length > 1;
  const latest = job.requests?.[0];
  const paused = player.phase === 'paused';
  return (
    <section className="panel handoff" aria-label="Delivery progress">
      <header>
        <ClipboardCheck />
        <h2>
          {done
            ? 'Batch complete'
            : repair
              ? 'In repair'
              : stranded
                ? 'Access needed'
                : job.rounds?.length
                  ? 'Round ' + (job.rounds.length + 1)
                  : 'Delivery run'}
        </h2>
        <span className="status">
          {job.confirmed.length} / {job.trip.stops.length - 1} delivered
        </span>
      </header>
      <progress
        max={job.trip.stops.length - 1}
        value={job.confirmed.length}
        aria-label="Confirmed deliveries"
      />
      {done ? (
        <p>
          {job.returned ? 'Warehouse return confirmed' : 'Last delivery confirmed'} ·{' '}
          {job.trip.stops.length - 1 - job.confirmed.length} returned
        </p>
      ) : (
        <div className="next">
          <div>
            <small>
              {review
                ? 'First reattempt'
                : waiting
                  ? 'Arrived at'
                  : id
                    ? 'Next delivery'
                    : 'Return to depot'}
            </small>
            <strong>{next.name}</strong>
          </div>
          {!!id && <b>{kg(next.weight_kg!)}</b>}
        </div>
      )}
      <div className="loadLine">
        <span>{kg(load)} on board</span>
        <b>{frame.efficiency.toFixed(2)} km/L</b>
      </div>
      {!done && (
        <div className="tripSpeed">
          <span>
            {status.condition} · {frame.trafficLevel} traffic
          </span>
          <b>{(paused || waiting ? 0 : frame.speed).toFixed(1)} km/h</b>
        </div>
      )}
      <dl>
        <div>
          <dt>Trip clock</dt>
          <dd data-clock="elapsed">{clock(frame.elapsed)}</dd>
        </div>
        <div>
          <dt>Covered</dt>
          <dd>{km(frame.distance)}</dd>
        </div>
        <div>
          <dt>Remaining</dt>
          <dd>
            {job.inaccessible?.length
              ? 'On hold'
              : km(Math.max(0, playback.timeline!.distance - frame.distance))}
          </dd>
        </div>
        <div>
          <dt>Fuel used</dt>
          <dd>{frame.liters.toFixed(2)} L</dd>
        </div>
        <div>
          <dt>Fuel cost</dt>
          <dd>{money(frame.cost)}</dd>
        </div>
        <div>
          <dt>{done ? 'Finished' : review ? 'Status' : waiting ? 'Arrived' : 'ETA'}</dt>
          <dd>
            {stranded
              ? 'On hold'
              : review
                ? 'Ready'
                : eta(startMinutes + ((frame.leg?.arrival ?? frame.elapsed) + downtime) / 60)}
          </dd>
        </div>
      </dl>
      <QueueCounts timeline={playback.timeline!} done={done} open={report} />
      {!!job.inaccessible?.length && (
        <p className="incidentAlert">
          On hold · {job.inaccessible.map((id) => job.trip.stops[id].name).join(', ')}
        </p>
      )}
      {!repair && !job.inaccessible?.length && (canPrioritize || latest) && (
        <button className="routeAction" onClick={priority}>
          <Zap />
          <span>
            {canPrioritize ? 'Prioritize a customer' : 'Priority history'}
            {latest && (
              <small>
                {job.trip.stops[latest.stop].name} · {eta(startMinutes + latest.before / 60)} →{' '}
                {eta(startMinutes + latest.after / 60)}
              </small>
            )}
          </span>
          <ChevronRight />
        </button>
      )}
      {!done && !waiting && !repair && (
        <button className="routeAction issueAction" onClick={issue}>
          <TriangleAlert />
          <span>{stranded ? 'Manage road closures' : 'Report an issue'}</span>
          <ChevronRight />
        </button>
      )}
      {repair ? (
        <button className="primary" onClick={issue}>
          <Wrench />
          View repair · {clock(downtime)}
        </button>
      ) : stranded ? (
        <small>Reopen a road to continue this trip.</small>
      ) : done && deadline.ticket ? (
        <NextOffer deadline={deadline} review={another} planned={moreTrips} />
      ) : done ? (
        <button className="outline" onClick={another}>
          {moreTrips ? 'Review remaining trips' : 'Find another batch'} <ArrowRight />
        </button>
      ) : waiting ? (
        <button className="primary" onClick={confirm}>
          <Check />
          {review ? 'Review reattempt route' : id ? 'Confirm delivery' : 'Confirm return'}
        </button>
      ) : (
        <>
          <div className="controls">
            <button className="primary" onClick={toggle}>
              {paused ? <Play /> : <Pause />}
              {paused ? 'Resume' : 'Pause'}
            </button>
            <label className="rate">
              <select
                aria-label="Playback speed"
                value={player.rate}
                onChange={(e) => setRate(Number(e.target.value) as Rate)}
              >
                {rates.map((rate) => (
                  <option value={rate} key={rate}>
                    {rate}×
                  </option>
                ))}
              </select>
              <ChevronDown />
            </label>
          </div>
          <small className="arrivalHint">
            {id ? 'Confirm each package on arrival.' : 'Confirm your return at the depot.'}
          </small>
        </>
      )}
    </section>
  );
}
