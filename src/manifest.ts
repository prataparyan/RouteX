import type { RoadState } from './incidents.ts';
import type { RetryRound } from './rounds.ts';
import { maxAttempts, type Attempt } from './attempts.ts';
import { traffic, type Stop, type Route } from '../shared.ts';
import type { Trip, StopRow } from './utils.ts';

export const presets = [
  { name: 'Scooter', mileage: 60, capacity: 30, threshold: 10, loss: 5 },
  { name: 'Motorcycle', mileage: 50, capacity: 50, threshold: 20, loss: 3 },
  { name: 'Petrol car', mileage: 20, capacity: 200, threshold: 75, loss: 2 },
  { name: 'Diesel car', mileage: 25, capacity: 250, threshold: 100, loss: 2 },
  { name: 'Delivery van', mileage: 15, capacity: 500, threshold: 75, loss: 1.25 },
  { name: 'Mini truck', mileage: 10, capacity: 1000, threshold: 250, loss: 0.75 },
] as const;
export const conditions = { Excellent: 1, Good: 0.95, Average: 0.85, Poor: 0.75 };
export { traffic };
export interface Vehicle {
  name: string;
  capacity: number | null;
  availableKg?: number;
  threshold: number;
  loss: number;
  condition: keyof typeof conditions;
  traffic: keyof typeof traffic;
}
export const roundKg = (value: number) => Math.round(value * 1000) / 1000;
export const kg = (value: number) => roundKg(value).toLocaleString('en-IN') + ' kg';
export function validWeight(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    value > 0 &&
    Number.isSafeInteger(Math.round(value * 1000)) &&
    roundKg(value) === value
  );
}
export function toStops(rows: StopRow[]): Stop[] {
  return rows.map((row, i) => {
    const text = row.weight_kg;
    const weight = text?.trim() ? Number(text) : undefined;
    if (
      text !== undefined &&
      (i === 0 ? weight !== 0 : !validWeight(weight) || !/^\d+(\.\d{1,3})?$/.test(text.trim()))
    )
      throw Error(
        'Row ' +
          (i + 2) +
          ' · ' +
          (i === 0
            ? 'The depot must weigh 0 kg.'
            : 'Enter a positive weight in kg with up to three decimal places.'),
      );
    return {
      name: row.name,
      lat: row.lat?.trim() ? Number(row.lat) : NaN,
      lng: row.lng?.trim() ? Number(row.lng) : NaN,
      weight_kg: i === 0 ? 0 : weight,
    };
  });
}
export function totalLoad(stops: Stop[]) {
  return roundKg(stops.slice(1).reduce((sum, s) => sum + (s.weight_kg ?? 0), 0));
}
export function missingWeights(stops: Stop[]) {
  return stops.slice(1).filter((s) => !validWeight(s.weight_kg)).length;
}
export function capacityError(
  load: number,
  vehicle: Pick<Vehicle, 'name' | 'capacity' | 'availableKg'>,
) {
  const limit = vehicle.availableKg ?? vehicle.capacity;
  if (limit === null || load <= limit) return '';
  const next = presets.find((p) => p.capacity >= load);
  return (
    vehicle.name +
    ' can carry up to ' +
    kg(limit) +
    '. Your ' +
    kg(load) +
    ' load is ' +
    kg(load - limit) +
    ' over capacity. ' +
    (next
      ? 'Choose a ' + next.name.toLowerCase() + ' (' + kg(next.capacity) + ') or larger.'
      : 'Choose a suitable custom vehicle or reduce the load.')
  );
}
export function mileage(trip: Trip, load: number, roadFactor = 1) {
  const v = trip.vehicle;
  if (!v) return trip.efficiency;
  const steps = Math.floor(Math.max(0, roundKg(load - v.threshold)) / 5);
  // Bound numerical underflow for extreme custom inputs.
  const factor = Math.max(0.000001, (1 - v.loss / 100) ** steps);
  return (
    trip.efficiency * conditions[v.condition] * traffic[v.traffic].efficiency * factor * roadFactor
  );
}
export function drivingSpeed(trip: Trip) {
  return trip.speed * (trip.vehicle ? traffic[trip.vehicle.traffic].speed : 1);
}
export interface Assignment extends RoadState {
  rounds?: RetryRound[];
  departurePlan?: { distance: number; seconds: number; cost: number };
  totals?: { meters: number; seconds: number; liters: number; cost: number };
  requests?: import('./priority.ts').PriorityChange[];
  firstLegs?: Route['legs'];
  partner: string;
  trip: Trip;
  // Stop indices are stable even if two deliveries share a location and name.
  order?: number[];
  confirmed: number[];
  returned: boolean;
  attempts?: Attempt[];
  returnWait?: number;
  // Road legs added after the last original delivery, including the new return leg.
  tail?: Route['legs'];
}
export function assign(draft: Trip, partner: string): Assignment {
  if (!partner.trim()) throw Error('Enter a delivery partner name.');
  if (draft.stops.length < 2 || missingWeights(draft.stops) || draft.stops[0].weight_kg !== 0)
    throw Error('Enter a weight for every delivery before assigning.');
  return {
    partner: partner.trim(),
    trip: { ...draft, stops: draft.stops.map((s) => ({ ...s })), vehicle: undefined },
    confirmed: [],
    returned: false,
  };
}
export function vehicleError(trip: Trip) {
  if (!trip.vehicle) return 'Select a vehicle to check capacity.';
  const v = trip.vehicle;
  const preset = presets.find((p) => p.name === v.name);
  if (
    !v.name?.trim() ||
    (v.availableKg !== undefined &&
      (!validWeight(v.availableKg) || (v.capacity !== null && v.availableKg > v.capacity))) ||
    !(trip.efficiency > 0) ||
    !Number.isFinite(trip.efficiency) ||
    !Object.hasOwn(conditions, v.condition) ||
    !Object.hasOwn(traffic, v.traffic) ||
    !Number.isFinite(v.loss) ||
    v.loss < 0 ||
    v.loss >= 100 ||
    !Number.isFinite(v.threshold) ||
    v.threshold < 0 ||
    (v.capacity !== null &&
      (!preset ||
        preset.capacity !== v.capacity ||
        preset.threshold !== v.threshold ||
        preset.loss !== v.loss))
  )
    return 'Check the vehicle settings.';
  return capacityError(totalLoad(trip.stops), trip.vehicle);
}
export function startDelivery(job: Assignment, order: number[]): Assignment {
  const error = vehicleError(job.trip);
  if (error) throw Error(error);
  const ids = order.slice(1, job.trip.loop ? -1 : undefined);
  if (
    job.order ||
    order[0] !== 0 ||
    (job.trip.loop && order.at(-1) !== 0) ||
    ids.length !== job.trip.stops.length - 1 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !Number.isInteger(id) || id < 1 || id >= job.trip.stops.length)
  )
    throw Error('Choose a valid route for this assignment.');
  return { ...job, order: ids };
}
// Older snapshots only contain successful handovers and a service allowance.
export function history(job: Assignment): Attempt[] {
  return (
    job.attempts ??
    job.confirmed.map((stop) => ({ stop, outcome: 'delivered', wait: job.trip.service * 60 }))
  );
}
export function needsDepot(job: Assignment) {
  return job.trip.loop || !!job.attempts?.some((a) => a.outcome === 'failed');
}
export function complete(job: Assignment) {
  return (
    !!job.order && history(job).length === job.order.length && (!needsDepot(job) || job.returned)
  );
}
export function confirmStop(job: Assignment, id: number, attempt?: Attempt): Assignment {
  const visits = history(job);
  if (!job.order || complete(job) || id !== (job.order[visits.length] ?? 0))
    throw Error('Confirm the next stop in the delivery list.');
  if (!id) return { ...job, returned: true, returnWait: attempt?.wait ?? 0 };
  const a: Attempt = attempt ?? { stop: id, outcome: 'delivered', wait: 0 };
  if (
    a.stop !== id ||
    (a.outcome === 'retry' && visits.filter((v) => v.stop === id).length >= maxAttempts - 1)
  )
    throw Error('This package has reached its attempt limit.');
  return {
    ...job,
    attempts: [...visits, a],
    order: a.outcome === 'retry' ? [...job.order, id] : job.order,
    confirmed: a.outcome === 'delivered' ? [...job.confirmed, id] : job.confirmed,
  };
}
export function remainingLoad(job: Assignment) {
  if (job.returned) return 0;
  return roundKg(
    totalLoad(job.trip.stops) -
      job.confirmed.reduce((sum, id) => sum + job.trip.stops[id].weight_kg!, 0),
  );
}
