import { readFileSync } from 'node:fs';
import { solve, requireInput as check } from './runtime.ts';
import {
  isRecord,
  type Point,
  type RouteResult,
  type SolverResult,
  type Stop,
  type StreetData,
} from './shared.ts';

const map: StreetData = JSON.parse(
  readFileSync(new URL('./public/streets.json', import.meta.url), 'utf8'),
);
const {
  points,
  roads,
  bounds: [[south, west], [north, east]],
} = map;
function meters([a, b]: Point, [c, d]: Point) {
  const r = Math.PI / 180;
  const h =
    Math.sin(((a - c) * r) / 2) ** 2 +
    Math.cos(a * r) * Math.cos(c * r) * Math.sin(((b - d) * r) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}
const edges: string[] = [],
  out: number[][] = points.map(() => []),
  back: number[][] = points.map(() => []);
function add(a: number, b: number) {
  out[a].push(b);
  back[b].push(a);
  edges.push(a + ' ' + b + ' ' + meters(points[a], points[b]).toFixed(4));
}
for (const [, ids, dir] of roads) {
  for (let i = 1; i < ids.length; i++) {
    if (dir >= 0) add(ids[i - 1], ids[i]);
    if (dir <= 0) add(ids[i], ids[i - 1]);
  }
}
// Kosaraju's algorithm. Only snap to the largest mutually reachable component.
function largestComponent() {
  const visited = new Set<number>(),
    order: number[] = [];
  for (let i = 0; i < points.length; i++) {
    const stack = [i];
    while (stack.length) {
      const n = stack.pop()!;
      if (n < 0) {
        order.push(~n);
        continue;
      }
      if (visited.has(n)) continue;
      visited.add(n);
      stack.push(~n, ...out[n]);
    }
  }
  visited.clear();
  let main: number[] = [];
  for (const seed of order.reverse()) {
    if (visited.has(seed)) continue;
    const stack = [seed],
      component: number[] = [];
    while (stack.length) {
      const n = stack.pop()!;
      if (visited.has(n)) continue;
      visited.add(n);
      component.push(n);
      stack.push(...back[n]);
    }
    if (component.length > main.length) main = component;
  }
  return main;
}
const main = largestComponent();
function readStop(s: unknown): Stop {
  check(
    isRecord(s) &&
      typeof s.name === 'string' &&
      s.name.trim().length &&
      s.name.length <= 65 &&
      !/[\r\n\0]/.test(s.name),
    'Every stop needs a name of up to 65 characters.',
  );
  check(
    typeof s.lat === 'number' &&
      typeof s.lng === 'number' &&
      Number.isFinite(s.lat) &&
      Number.isFinite(s.lng) &&
      s.lat >= south &&
      s.lat <= north &&
      s.lng >= west &&
      s.lng <= east,
    s.name + ' is outside the offline map. Choose a point in the mapped area.',
  );
  return { name: s.name, lat: s.lat, lng: s.lng };
}

export function snap(input: unknown) {
  const s = readStop(input);
  let best = Infinity,
    id = -1;
  for (const i of main) {
    const d = meters([s.lat, s.lng], points[i]);
    if (d < best) {
      id = i;
      best = d;
    }
  }
  check(
    id >= 0 && best <= 250,
    s.name + ' is too far from a connected road. Choose a closer point.',
  );
  return { node: id, offset: Math.round(best) };
}
const network = edges.join('\n');
export async function plan(body: unknown): Promise<RouteResult> {
  check(isRecord(body), 'Expected a JSON object.');
  const { stops, loop } = body;
  check(
    Array.isArray(stops) && stops.length >= 1 && stops.length <= 51,
    'Use one depot and up to 50 deliveries.',
  );
  check(typeof loop === 'boolean', 'Choose whether to return to the depot.');
  const snapped = stops.map(snap);
  const input =
    [points.length, edges.length, stops.length, Number(loop)].join(' ') +
    '\n' +
    network +
    '\n' +
    snapped.map((s) => s.node).join(' ') +
    '\n';
  const routes: SolverResult = JSON.parse(await solve(input));
  return { ...routes, snapped };
}
export const info = { nodes: points.length, connected: main.length, edges: edges.length };
