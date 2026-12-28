import { meters, type Stop } from '../shared.ts';
import { stopStatus, type Outcome } from './attempts.ts';
import {
  history,
  complete,
  roundKg,
  totalLoad,
  type Vehicle,
  type Assignment,
} from './manifest.ts';
import type { Trip } from './utils.ts';

export interface Rider {
  name: string;
  vehicle: Vehicle;
  efficiency: number;
  speed: number;
  price: number;
}
export interface Batch extends Assignment {
  id: string;
  // Each id indexes the uploaded manifest. Delivery order indexes the smaller batch.
  ids: number[];
}
export interface Pool {
  id: string;
  revision: number;
  trip: Trip;
  batches: Batch[];
}
export interface PoolView {
  pool: Pool | null;
  mine?: string;
}
export type Command =
  | { action: 'publish'; previous: string | null; trip: Trip }
  | { action: 'accept'; pool: string; ids: number[]; rider: Rider }
  | { action: 'release' | 'start'; batch: string }
  | { action: 'beginRound'; batch: string; visit: number }
  | {
      action: 'confirm';
      batch: string;
      stop: number;
      visit: number;
      outcome: Outcome | 'returned';
      wait: number;
      reason?: string;
    };

export function packageStatus(pool: Pool, id: number) {
  const batch = pool.batches.find((b) => b.ids.includes(id));
  if (!batch) return 'Available';
  const state = stopStatus(history(batch), batch.ids.indexOf(id) + 1, batch.returned);
  if (state !== 'Pending') return state;
  return batch.order ? 'On route' : 'Reserved';
}
export function available(pool: Pool) {
  const taken = new Set(pool.batches.flatMap((b) => b.ids));
  return pool.trip.stops.map((_, i) => i).filter((i) => i > 0 && !taken.has(i));
}
export function hasActive(pool: Pool) {
  return pool.batches.some((b) => !complete(b));
}
export const signature = (ids: number[]) => ids.join(',');
export function batchTrip(pool: Pool, ids: number[], rider: Rider): Trip {
  const trip = pool.trip;
  return {
    ...trip,
    stops: [trip.stops[0], ...ids.map((id) => trip.stops[id])],
    vehicle: rider.vehicle,
    speed: rider.speed,
    price: rider.price,
    efficiency: rider.efficiency,
  };
}
export const radius = 1500;
function separation(a: Stop, b: Stop) {
  return meters([a.lat, a.lng], [b.lat, b.lng]);
}
export interface Offer {
  ids: number[];
  weight: number;
  span: number;
  score: number;
}
export function suggestions(pool: Pool, capacity: number): Offer[] {
  if (!Number.isFinite(capacity) || capacity <= 0) return [];
  const stops = pool.trip.stops;
  const eligible = available(pool).filter((id) => stops[id].weight_kg! <= capacity);
  const offers = new Map<string, Offer>();
  // Every eligible address is tried as a centre. An overweight neighbour is skipped,
  // so one heavy parcel never blocks smaller ones in the same neighbourhood.
  for (const centre of eligible) {
    const neighbours = eligible
      .filter((i) => i !== centre)
      .map((i) => ({ i, d: separation(stops[centre], stops[i]) }))
      .filter((n) => n.d <= radius)
      .sort((a, b) => a.d - b.d || a.i - b.i);
    const ids = [centre];
    let weight = stops[centre].weight_kg!,
      span = 0;
    for (const { i, d } of neighbours) {
      const next = roundKg(weight + stops[i].weight_kg!);
      if (next > capacity) continue;
      weight = next;
      ids.push(i);
      span = d;
    }
    ids.sort((a, b) => a - b);
    const key = signature(ids);
    // Balance load utilization, drop count and compactness, with deterministic ties.
    const score =
      (0.55 * weight) / capacity +
      (0.3 * ids.length) / eligible.length +
      0.15 * (1 - span / radius);
    if (!offers.has(key) || offers.get(key)!.span > span)
      offers.set(key, { ids, weight, span, score });
  }
  return [...offers.values()].sort(
    (a, b) => b.score - a.score || a.span - b.span || a.ids[0] - b.ids[0],
  );
}
export function poolTotals(pool: Pool) {
  const ids = available(pool);
  const total = pool.trip.stops.length - 1;
  const delivered = pool.batches.reduce((n, b) => n + b.confirmed.length, 0);
  const returned = pool.batches.reduce(
    (n, b) => n + (b.returned ? b.ids.length - b.confirmed.length : 0),
    0,
  );
  return {
    returned,
    available: ids.length,
    delivered,
    total,
    claimed: total - ids.length - delivered - returned,
    weight: totalLoad([pool.trip.stops[0], ...ids.map((i) => pool.trip.stops[i])]),
  };
}
