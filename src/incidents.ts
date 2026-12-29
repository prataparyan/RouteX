import type { Disruption } from '../shared.ts';
import type { Assignment, Vehicle } from './manifest.ts';
import type { Rate } from './simulation.ts';

export type Issue =
  | { kind: 'block' | 'clear'; road: number }
  | { kind: 'traffic'; road?: number; level: Vehicle['traffic'] }
  | { kind: 'condition' | 'ready'; condition: Vehicle['condition'] }
  | { kind: 'repair' };

export interface Conditions {
  condition: Vehicle['condition'];
  traffic: Vehicle['traffic'];
}
export interface TravelChange extends Conditions {
  at: number;
  distance: number;
  currentEdge?: { end: number; level: Vehicle['traffic'] };
}
export interface RunEvent extends TravelChange {
  kind: Issue['kind'];
  title: string;
  onHold?: boolean;
  paused?: boolean;
  timestamp: number;
  visit: number;
  rate: Rate;
  liters: number;
  meters: number;
  seconds: number;
  road?: number;
  repair?: { at: number; duration: number };
}
export interface RoadState {
  disruptions?: Disruption[];
  incidents?: RunEvent[];
  // No handover is possible past this index until a closure is cleared.
  blockedFrom?: number;
  inaccessible?: number[];
}
export function routeVersion(b: Assignment) {
  return (b.requests?.length ?? 0) + (b.incidents?.length ?? 0);
}
export function repairOf(b?: Assignment) {
  const last = b?.incidents?.at(-1);
  return last?.kind === 'repair' ? last : undefined;
}
export function repairTime(event: RunEvent | undefined, now = Date.now()) {
  return event ? Math.max(0, (now - event.timestamp) / 1000) : 0;
}
export function repairs(b: Assignment) {
  return b.incidents?.flatMap((e) => (e.repair ? [e.repair] : [])) ?? [];
}
export function currentConditions(b: Assignment): Conditions {
  const { condition, traffic } = b.incidents?.at(-1) ?? b.trip.vehicle!;
  return { condition, traffic };
}
export function currentTrip(b: Assignment) {
  return { ...b.trip, vehicle: { ...b.trip.vehicle!, ...currentConditions(b) } };
}
export function routeFloor(b: Assignment, visit: number) {
  const change = b.incidents?.at(-1);
  const request = b.requests?.[0];
  return Math.max(
    change?.visit === visit ? change.at : 0,
    request?.visit === visit ? request.at : 0,
  );
}

export function runStatus(b: Assignment) {
  if (repairOf(b)) return 'In repair';
  if (b.blockedFrom === (b.attempts?.length ?? b.confirmed.length)) return 'Awaiting access';
  return b.order ? 'On route' : 'Reserved';
}
