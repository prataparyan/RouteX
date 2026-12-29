// The street graph and Leaflet use [latitude, longitude]. GeoJSON reverses them.
export type Point = [lat: number, lng: number];
export type Road = [tier: 0 | 1 | 2, vertices: number[], direction: -1 | 0 | 1, name: string];

export interface StreetData {
  attribution: string;
  date?: string;
  bounds: [southWest: Point, northEast: Point];
  points: Point[];
  roads: Road[];
  areas: [water: 0 | 1, boundary: Point[]][];
  labels?: [name: string, position: Point][];
}

export const routeEndpoint = '/api/route';

export interface Stop {
  name: string;
  lat: number;
  lng: number;
  weight_kg?: number;
}

export interface RouteRequest {
  stops: Stop[];
  loop: boolean;
  dispatch?: Dispatch;
}

export type RouteMode = 'original' | 'optimized';

export interface Route {
  meters: number;
  // Order indexes the requested stops. Each leg's path indexes the street graph.
  order: number[];
  legs: { meters: number; path: number[]; costs?: EdgeCost[] }[];
}

export interface SolverResult {
  exact: boolean;
  nearestMeters: number;
  twoOptMeters: number;
  original: Route;
  optimized: Route;
}

export interface RouteResult extends SolverResult {
  rerouted?: boolean;
  snapped: { node: number; offset: number }[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Great-circle distance used for both graph weights and vehicle interpolation.
export function meters([a, b]: Point, [c, d]: Point) {
  const r = Math.PI / 180;
  const h =
    Math.sin(((a - c) * r) / 2) ** 2 +
    Math.cos(a * r) * Math.cos(c * r) * Math.sin(((b - d) * r) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

export const traffic = {
  Clear: { speed: 1, efficiency: 1 },
  Moderate: { speed: 0.7, efficiency: 0.85 },
  Heavy: { speed: 0.4, efficiency: 0.65 },
  Severe: { speed: 0.15, efficiency: 0.45 },
};
export interface Disruption {
  level?: Exclude<keyof typeof traffic, 'Clear'>;
  road: number;
  kind: 'block' | 'traffic';
}
export interface Dispatch {
  // Finish the current edge, then start planning from this junction.
  origin: number;
  priority: number;
  // Exclude one delivery as the very first visit, keeping the FIFO baseline unchanged.
  avoidFirst?: number;
  disruptions: Disruption[];
  background?: keyof typeof traffic;
}
export interface EdgeCost {
  meters: number;
  // Effective distance at normal speed. Traffic increases this, not mileage.
  weight: number;
  fuelFactor?: number;
  localTraffic?: keyof typeof traffic;
}
