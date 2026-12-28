import { useEffect, useRef } from 'react';
import L from 'leaflet';
import type { Disruption, Point, RouteMode, RouteResult, Stop, StreetData } from '../shared.ts';
import 'leaflet/dist/leaflet.css';
import { stopStatus } from './attempts.ts';
import type { Frame, Timeline } from './simulation.ts';
import { Crosshair, Plus, Minus } from 'lucide-react';

function drawStreets(map: L.Map, geo: StreetData, dark: boolean) {
  map.createPane('streetNames').style.zIndex = '370';
  const renderer = L.canvas({ padding: 0.4, pane: 'tilePane' });
  const opts = { renderer, interactive: false };
  for (const [water, path] of geo.areas) {
    L.polygon(path, {
      ...opts,
      fillColor: water ? (dark ? '#16446a' : '#a3dafa') : dark ? '#1e4940' : '#bce5c6',
      fillOpacity: 0.9,
      stroke: false,
    }).addTo(map);
  }
  const lines: [L.Polyline, number][] = [],
    labels = new Map<string, { a: Point; b: Point; d: number }>();
  for (const [tier, ids, , name] of [...geo.roads].sort((a, b) => a[0] - b[0])) {
    const pts = ids.map((i) => geo.points[i]);
    const sizes = [3.8, 6, 8];
    const draw = (color: string, width: number) =>
      lines.push([L.polyline(pts, { ...opts, color, weight: width }).addTo(map), width]);
    if (tier > 0) draw(dark ? '#121212' : '#d3dce7', sizes[tier] + 1.8);
    draw(
      dark ? ['#242424', '#333333', '#484848'][tier] : tier === 2 ? '#fff9e1' : '#ffffff',
      sizes[tier],
    );
    if (name && tier) {
      const a = pts[0],
        b = pts[pts.length - 1],
        d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if ((labels.get(name)?.d ?? -1) < d) labels.set(name, { a, b, d });
    }
  }
  const names: [L.Marker, boolean][] = [];
  function label(name: string, latlng: Point, angle: number, area: boolean) {
    const text = document.createElement('span');
    text.textContent = name;
    text.style.transform = 'translate(-50%,-50%) rotate(' + angle + 'deg)';
    const icon = L.divIcon({
      className: area ? 'district' : 'streetname',
      html: text,
      iconSize: [0, 0],
    });
    names.push([
      L.marker(latlng, { pane: 'streetNames', icon, interactive: false, keyboard: false }).addTo(
        map,
      ),
      area,
    ]);
  }
  for (const [name, { a, b, d }] of labels) {
    if (d < 0.002) continue;
    const angle = (((Math.atan2(a[0] - b[0], b[1] - a[1]) * 180) / Math.PI + 270) % 180) - 90;
    label(name, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], angle, false);
  }
  for (const [name, p] of geo.labels || []) label(name, p, 0, true);
  function adjust() {
    const zoom = map.getZoom();
    for (const [line, width] of lines)
      line.setStyle({ weight: Math.min(24, width * 2 ** ((zoom - 15.6) * 0.65)) });
    const occupied: L.Point[] = [];
    for (const [mark, area] of [...names].reverse()) {
      const p = map.latLngToLayerPoint(mark.getLatLng());
      const hidden =
        (!area && zoom < 14.55) ||
        occupied.some((o) => Math.abs(p.x - o.x) < 145 && Math.abs(p.y - o.y) < 52);
      mark.setOpacity(hidden ? 0 : 1);
      if (!hidden) occupied.push(p);
    }
  }
  map.on('zoomend', adjust);
  adjust();
}
function pin(n: number, hot: boolean) {
  const icon =
    n === 0
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M3 21V8l9-5 9 5v13H3M7 21V11h10v10M7 15h10"/></svg>'
      : n;
  return L.divIcon({
    html:
      '<div class="pin ' + (n === 0 ? 'hub ' : '') + (hot ? 'hot' : '') + '">' + icon + '</div>',
    className: 'point',
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  });
}
interface StreetMapProps {
  geo: StreetData;
  result?: RouteResult;
  stops: Stop[];
  select: (index: number) => void;
  add: (point: L.LatLng) => void;
  adding: boolean;
  hot: number | null;
  mode: RouteMode;
  dark: boolean;
  timeline?: Timeline;
  frame?: Frame;
  running: boolean;
  compact: boolean;
  disruptions?: Disruption[];
  priority?: Stop[];
  eligible?: number[];
  statuses?: string[];
}

export default function StreetMap({
  geo,
  result,
  stops,
  select,
  add,
  adding,
  hot,
  mode,
  dark,
  timeline,
  frame,
  running,
  compact,
  disruptions,
  eligible,
  priority,
  statuses,
}: StreetMapProps) {
  const div = useRef<HTMLDivElement>(null),
    instance = useRef<L.Map | null>(null),
    actions = useRef({ add, select, adding }),
    fit = useRef(() => {}),
    pins = useRef<{ marker: L.Marker; position: number; i: number }[]>([]);
  const motion = useRef<{
    van: L.Marker;
    remainder: L.Polyline;
    flow: L.Polyline;
    segment: L.Polyline;
    vertex: number;
    angle: number;
  } | null>(null);
  const delivered = frame?.delivered ?? 0;
  const visited = frame?.visited ?? 0;
  const active = !!frame;
  useEffect(() => {
    if (!adding) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape')
        div.current?.parentElement?.querySelector<HTMLButtonElement>('.pickHint,.hint')?.click();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [adding]);
  const finished = !!frame && !frame.leg;
  actions.current = { add, select, adding };
  useEffect(() => {
    if (!div.current) return;
    const map = L.map(div.current, {
      zoomControl: false,
      zoomSnap: 0.1,
      zoomDelta: 0.5,
      minZoom: 12.5,
      maxZoom: 18.5,
      maxBounds: L.latLngBounds(geo.bounds).pad(1.25),
      maxBoundsViscosity: 0.95,
      attributionControl: false,
    });
    instance.current = map;
    map.fitBounds(geo.bounds);
    drawStreets(map, geo, dark);
    map.on('click', (e) => {
      if (actions.current.adding) actions.current.add(e.latlng);
    });
    const resize = new ResizeObserver(() => {
      map.invalidateSize();
      fit.current();
    });
    resize.observe(div.current);
    return () => {
      resize.disconnect();
      map.remove();
      instance.current = null;
    };
  }, [geo, dark]);
  useEffect(() => {
    const map = instance.current;
    if (!map || !result || !timeline) return;
    const route = result[mode],
      snapped = result.snapped;
    const group = L.layerGroup().addTo(map);
    const path = statuses ? [] : timeline.path;
    const opts: L.PolylineOptions = {
      interactive: false,
      lineCap: 'round',
      lineJoin: 'round',
      smoothFactor: 0.3,
    };
    const line = (points: Point[], color: string, weight: number, className = '') =>
      L.polyline(points, { ...opts, color, weight, className }).addTo(group);
    if (path.length > 1) {
      line(path, 'var(--casing)', 10);
      line(path, 'var(--traveled)', 6);
    }
    const remainder = line(path, 'var(--route)', 6, 'remaining');
    const segment = line([], 'var(--route)', 6);
    const flow = line(path, '#ffffff', 2.5, 'flow');
    const van = L.marker(path[0] ?? geo.points[snapped[0].node], {
      interactive: false,
      keyboard: false,
      zIndexOffset: 2000,
      icon: L.divIcon({
        className: 'vehicle',
        iconSize: [28, 42],
        iconAnchor: [14, 21],
        html: '<img alt="" src="/van.svg" />',
      }),
    });
    if (active && !finished && path.length) van.addTo(group);
    motion.current = { van, remainder, flow, segment, vertex: -1, angle: 0 };
    pins.current = [];
    for (const [position, i] of route.order.entries()) {
      if (position && (i === 0 || route.order.lastIndexOf(i) !== position)) continue;
      const title = stops[i].name + (i && statuses ? ' · ' + statuses[i] : '');
      const tip = document.createElement('span');
      tip.textContent = title;
      const marker = L.marker(geo.points[snapped[i].node], {
        icon: pin(position, false),
        title,
        alt: title,
        riseOnHover: true,
      }).bindTooltip(tip, { direction: 'top', offset: [0, -15] });
      marker
        .on('click', () =>
          actions.current.adding
            ? actions.current.add(marker.getLatLng())
            : actions.current.select(i),
        )
        .addTo(group);
      pins.current.push({ marker, position, i });
    }
    fit.current = () => {
      const bounds = L.latLngBounds([...path, ...snapped.map((s) => geo.points[s.node])]);
      const width = map.getSize().x;
      const docked = width < 700;
      // Leave the complete route clear of the dashboard and zoom controls.
      const side = docked || !timeline.drops ? 62 : compact ? 205 : 357;
      const small = width < 480;
      map.fitBounds(bounds, {
        paddingTopLeft: [small ? 28 : 42, small ? 75 : 90],
        paddingBottomRight: [side, docked ? 65 : 80],
        maxZoom: 16.7,
        animate: false,
      });
    };
    fit.current();
    return () => {
      group.remove();
      motion.current = null;
      pins.current = [];
      fit.current = () => {};
    };
  }, [geo, result, stops, mode, dark, timeline, active, finished, compact, statuses]);
  useEffect(() => {
    const map = instance.current;
    if (!map) return;
    const group = L.layerGroup().addTo(map);
    const draw = (
      id: number,
      color: string,
      weight: number,
      opacity: number,
      dashArray?: string,
    ) => {
      const points = geo.roads[id][1].map((n) => geo.points[n]);
      L.polyline(points, { interactive: false, color, weight, opacity, dashArray }).addTo(group);
    };
    disruptions?.forEach(({ road, kind }) =>
      draw(
        road,
        kind === 'block' ? '#ed4545' : '#f59a18',
        7,
        0.97,
        kind === 'block' ? '7 5' : undefined,
      ),
    );
    eligible?.forEach((road) => draw(road, '#05bf98', 9, 0.8));
    return () => {
      group.remove();
    };
  }, [eligible, disruptions, geo, dark, timeline, active, compact, finished]);
  useEffect(() => {
    const layers = motion.current,
      position = frame?.position;
    if (!layers || !position || !timeline) return;
    const { point, angle, vertex } = position;
    const { path } = timeline;
    if (layers.vertex !== vertex) {
      const remaining = path.slice(vertex + 1);
      layers.remainder.setLatLngs(remaining);
      layers.flow.setLatLngs(remaining);
      layers.vertex = vertex;
    }
    layers.segment.setLatLngs(!finished && path[vertex + 1] ? [point, path[vertex + 1]] : []);
    layers.van.setLatLng(point);
    const el = layers.van.getElement();
    if (el) {
      layers.angle += ((((angle - layers.angle) % 360) + 540) % 360) - 180;
      el.style.setProperty('--heading', layers.angle + 'deg');
    }
  }, [frame, timeline, dark, compact, finished]);
  useEffect(() => {
    for (const { marker, position, i } of pins.current) {
      marker.setIcon(pin(timeline ? timeline.packages.indexOf(i) + 1 : position, hot === i));
      marker.setZIndexOffset(hot === i ? 1000 : 0);
      const pinEl = marker.getElement()?.firstElementChild;
      const state =
        statuses?.[i] ??
        (timeline?.attempts.length
          ? stopStatus(timeline.attempts, i, finished)
          : position <= delivered
            ? 'Delivered'
            : 'Pending');
      if (i) pinEl?.setAttribute('data-state', state);
      pinEl?.classList.toggle('done', !!i && state === 'Delivered');
      pinEl?.classList.toggle(
        'rush',
        position > visited &&
          (state === 'Pending' || state === 'Reattempt') &&
          !!priority?.includes(stops[i]),
      );
      pinEl?.classList.toggle('nextPin', !!i && active && position === visited + 1);
    }
  }, [
    hot,
    result,
    mode,
    delivered,
    visited,
    active,
    finished,
    dark,
    compact,
    timeline,
    stops,
    priority,
    statuses,
  ]);
  return (
    <>
      <div
        className={
          'map ' +
          (adding ? 'placing ' : '') +
          (running && !frame?.serving && !frame?.repair ? 'moving' : '')
        }
        ref={div}
        aria-label="Delivery map"
      />
      <div className="zoombar">
        <button aria-label="Fit route" title="Fit route" onClick={() => fit.current()}>
          <Crosshair />
        </button>
        <button aria-label="Zoom in" onClick={() => instance.current?.zoomIn(0.5)}>
          <Plus />
        </button>
        <button aria-label="Zoom out" onClick={() => instance.current?.zoomOut(0.5)}>
          <Minus />
        </button>
      </div>
      <a
        className="copyright"
        target="_blank"
        rel="noreferrer"
        href="https://www.openstreetmap.org/copyright"
      >
        © OpenStreetMap contributors
      </a>
    </>
  );
}
