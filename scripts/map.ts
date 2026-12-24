// Convert an Overpass JSON "out geom" response into a compact road graph.
import { readFileSync, writeFileSync } from 'node:fs';
import type { Point, Road, StreetData } from '../shared.ts';

type Coordinate = { lat: number; lon: number };
interface OverpassData {
  osm3s?: { timestamp_osm_base?: string };
  elements: {
    tags?: Record<string, string>;
    geometry?: (Coordinate | null)[];
    nodes?: number[];
  }[];
}
const [south, west, north, east] = process.argv.slice(3).map(Number);
if (!(south < north && west < east))
  throw Error('Usage: npm run map -- file.json south west north east');
const source: OverpassData = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const points: Point[] = [],
  ids = new Map<number, number>(),
  roads: Road[] = [],
  areas: StreetData['areas'] = [];
const classes = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'living_street',
  'service',
];
for (const { tags: t = {}, geometry: g = [], nodes = [] } of source.elements) {
  if (g.length < 2 || !g.every((p) => p !== null)) continue;
  if (t.leisure === 'park' || t.natural === 'water') {
    areas.push([t.natural === 'water' ? 1 : 0, g.map((p) => [p.lat, p.lon])]);
    continue;
  }
  const type = t.highway?.replace(/_link$/, '');
  if (
    !type ||
    !classes.includes(type) ||
    ['no', 'private'].includes(t.motor_vehicle || t.vehicle || t.access) ||
    t.area === 'yes'
  )
    continue;
  const direction: Road[2] =
    t.oneway === '-1'
      ? -1
      : ['yes', 'true', '1'].includes(t.oneway) ||
          (!t.oneway && (t.junction === 'roundabout' || type === 'motorway'))
        ? 1
        : 0;
  const tier: Road[0] = classes.indexOf(type) < 4 ? 2 : type === 'tertiary' ? 1 : 0;
  let segment: number[] = [];
  function finish() {
    if (segment.length > 1) roads.push([tier, segment, direction, t['name:en'] || t.name || '']);
    segment = [];
  }
  for (let i = 0; i < g.length; i++) {
    const { lat, lon } = g[i];
    if (lat < south || lat > north || lon < west || lon > east) {
      finish();
      continue;
    }
    let vertex = ids.get(nodes[i]);
    if (vertex === undefined) {
      vertex = points.length;
      ids.set(nodes[i], vertex);
      points.push([lat, lon]);
    }
    segment.push(vertex);
  }
  finish();
}
if (!roads.length || points.length > 60000)
  throw Error('Select a neighbourhood with at most 60,000 road vertices.');
const map: StreetData = {
  attribution: '© OpenStreetMap contributors, ODbL 1.0',
  date: source.osm3s?.timestamp_osm_base,
  bounds: [
    [south, west],
    [north, east],
  ],
  points,
  roads,
  areas,
};
writeFileSync('public/streets.json', JSON.stringify(map));
console.log(points.length + ' nodes, ' + roads.length + ' road sections');
