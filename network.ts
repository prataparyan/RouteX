import { readFileSync } from 'node:fs';
import { solve, requireInput as check } from './runtime.ts';
import {
  isRecord,
  meters,
  traffic,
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
export const roadPoints = points;
export const streetMap = map;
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

export async function roadMatrix(stops: Stop[]): Promise<number[][]> {
  const ids = stops.map((s) => snap(s).node);
  const input =
    [[points.length, edges.length, ids.length, 1].join(' '), network, ids.join(' ')].join('\n') +
    '\n';
  return JSON.parse(await solve(input, ['--matrix']));
}

function dispatchGraph(value: unknown, count: number) {
  check(isRecord(value), 'Invalid dispatch request.');
  const { origin, priority, disruptions } = value;
  check(typeof origin === 'number' && main.includes(origin), 'Choose a connected start junction.');
  check(
    typeof priority === 'number' && Number.isInteger(priority) && priority >= 0 && priority < count,
    'Invalid priority queue.',
  );
  const avoidFirst = value.avoidFirst ?? 0;
  check(
    typeof avoidFirst === 'number' &&
      Number.isInteger(avoidFirst) &&
      (avoidFirst === 0 || (priority === 0 && count > 2 && avoidFirst > 0 && avoidFirst < count)),
    'Invalid first-stop constraint.',
  );
  check(Array.isArray(disruptions) && disruptions.length <= roads.length, 'Invalid road events.');
  const baseline = value.background ?? 'Clear';
  check(
    typeof baseline === 'string' && Object.hasOwn(traffic, baseline),
    'Invalid background traffic.',
  );
  const base = traffic[baseline as keyof typeof traffic];
  const rules = new Map<
    string,
    'block' | { time: number; fuel: number; level: keyof typeof traffic }
  >();
  for (const item of disruptions) {
    check(
      isRecord(item) &&
        typeof item.road === 'number' &&
        Number.isInteger(item.road) &&
        roads[item.road] &&
        (item.kind === 'block' || item.kind === 'traffic'),
      'Invalid road event.',
    );
    const level = item.level ?? 'Heavy';
    check(
      typeof level === 'string' && level !== 'Clear' && Object.hasOwn(traffic, level),
      'Invalid traffic level.',
    );
    const local = traffic[level as keyof typeof traffic];
    // The more severe condition applies. Do not count background traffic twice.
    const rule =
      item.kind === 'block'
        ? 'block'
        : {
            level: level as keyof typeof traffic,
            time: Math.max(1, base.speed / local.speed),
            fuel: Math.min(1, local.efficiency / base.efficiency),
          };
    const ids = roads[item.road][1];
    for (let j = 1; j < ids.length; j++) {
      for (const key of [ids[j - 1] + ' ' + ids[j], ids[j] + ' ' + ids[j - 1]]) {
        const prior = rules.get(key);
        if (
          prior !== 'block' &&
          (!prior || rule === 'block' || traffic[rule.level].speed < traffic[prior.level].speed)
        )
          rules.set(key, rule);
      }
    }
  }
  const adjusted: string[] = [];
  for (const edge of edges) {
    const sep = edge.lastIndexOf(' '),
      key = edge.slice(0, sep);
    const rule = rules.get(key);
    if (rule !== 'block')
      adjusted.push(rule ? key + ' ' + Number(edge.slice(sep + 1)) * rule.time : edge);
  }
  return {
    origin,
    priority,
    avoidFirst,
    rules,
    network: adjusted.join('\n'),
    size: adjusted.length,
  };
}

export async function plan(body: unknown): Promise<RouteResult> {
  check(isRecord(body), 'Expected a JSON object.');
  const { stops, loop } = body;
  check(
    Array.isArray(stops) && stops.length >= 1 && stops.length <= 51,
    'Use one depot and up to 50 deliveries.',
  );
  check(typeof loop === 'boolean', 'Choose whether to return to the depot.');
  const snapped = stops.map(snap);
  const live = body.dispatch === undefined ? null : dispatchGraph(body.dispatch, stops.length);
  const ids = snapped.map((s) => s.node);
  if (live) ids[0] = live.origin;
  const input =
    [
      [points.length, live?.size ?? edges.length, stops.length, Number(loop)].join(' '),
      live?.network ?? network,
      ids.join(' '),
      ...(live ? [[snapped[0].node, live.priority, live.avoidFirst].join(' ')] : []),
    ].join('\n') + '\n';
  let routes: SolverResult;
  try {
    routes = JSON.parse(await solve(input));
  } catch (error) {
    if (live && isRecord(error) && error.code === 2)
      throw Object.assign(
        Error(
          'This change leaves a required road connection unreachable. Choose another road or stop. The previous route is still active.',
        ),
        { status: 400, code: 'UNREACHABLE' },
      );
    throw error;
  }
  if (live) {
    // Native costs represent travel time in equivalent free-flow metres.
    // Recover physical distances for the odometer and fuel estimates.
    for (const route of [routes.original, routes.optimized]) {
      for (const leg of route.legs) {
        leg.costs = leg.path.slice(1).map((b, i) => {
          const a = leg.path[i];
          const length = Number(meters(points[a], points[b]).toFixed(4));
          const rule = live.rules.get(a + ' ' + b);
          check(rule !== 'block', 'That road is closed. Choose another section.');
          return {
            meters: length,
            weight: length * (rule?.time ?? 1),
            fuelFactor: rule?.fuel,
            localTraffic: rule?.level,
          };
        });
        leg.meters = leg.costs.reduce((sum, e) => sum + e.meters, 0);
      }
      route.meters = route.legs.reduce((sum, l) => sum + l.meters, 0);
    }
    return { ...routes, snapped, rerouted: true };
  }
  return { ...routes, snapped };
}
export const info = { nodes: points.length, connected: main.length, edges: edges.length };

// If a closure disconnects the remaining tour, find the customers that
// are still mutually accessible. This graph is local to the reporting run.
export function disconnected(
  origin: number,
  stops: Stop[],
  disruptions: import('./shared.ts').Disruption[],
) {
  const { rules } = dispatchGraph({ origin, priority: 0, disruptions }, stops.length);
  function flood(start: number, graph: number[][]) {
    const reached = new Set([start]);
    for (const a of reached) {
      for (const b of graph[a]) if (rules.get(a + ' ' + b) !== 'block') reached.add(b);
    }
    return reached;
  }
  const forward = flood(origin, out);
  const depot = snap(stops[0]).node;
  const target = forward.has(depot) ? depot : origin;
  const inward = flood(target, back);
  const outward = flood(target, out);
  return stops
    .map((stop, i) => {
      const node = snap(stop).node;
      return forward.has(node) && inward.has(node) && outward.has(node) ? -1 : i;
    })
    .filter((i) => i >= 0);
}
