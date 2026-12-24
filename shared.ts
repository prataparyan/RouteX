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
}

export interface RouteRequest {
  stops: Stop[];
  loop: boolean;
}

export type RouteMode = 'original' | 'optimized';

export interface Route {
  meters: number;
  // Order indexes the requested stops. Each leg's path indexes the street graph.
  order: number[];
  legs: { meters: number; path: number[] }[];
}

export interface SolverResult {
  exact: boolean;
  nearestMeters: number;
  twoOptMeters: number;
  original: Route;
  optimized: Route;
}

export interface RouteResult extends SolverResult {
  snapped: { node: number; offset: number }[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
