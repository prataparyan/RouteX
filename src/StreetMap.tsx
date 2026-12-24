import { useEffect, useRef } from 'react';
import L from 'leaflet';
import type { Point, RouteMode, RouteResult, Stop, StreetData } from '../shared.ts';
import 'leaflet/dist/leaflet.css';
import { Crosshair, Plus, Minus } from 'lucide-react';

function drawStreets(map: L.Map, geo: StreetData) {
  map.createPane('streetNames').style.zIndex = '370';
  const renderer = L.canvas({ padding: 0.4, pane: 'tilePane' });
  const opts = { renderer, interactive: false };
  for (const [water, path] of geo.areas) {
    L.polygon(path, {
      ...opts,
      fillColor: water ? '#a9d9ed' : '#c3dfb9',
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
    if (tier > 0) draw('#dfdfd7', sizes[tier] + 1.8);
    draw(tier === 2 ? '#fff4c5' : '#fffefa', sizes[tier]);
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
        (!area && zoom < 14.9) ||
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
}: StreetMapProps) {
  const div = useRef<HTMLDivElement>(null),
    instance = useRef<L.Map | null>(null),
    actions = useRef({ add, select, adding }),
    fit = useRef(() => {}),
    pins = useRef<{ marker: L.Marker; position: number; i: number }[]>([]);
  actions.current = { add, select, adding };
  useEffect(() => {
    if (!div.current) return;
    const map = L.map(div.current, {
      zoomControl: false,
      zoomSnap: 0.1,
      zoomDelta: 0.5,
      minZoom: 14.4,
      maxZoom: 18.5,
      maxBounds: L.latLngBounds(geo.bounds).pad(0.1),
      maxBoundsViscosity: 0.95,
      attributionControl: false,
    });
    instance.current = map;
    map.fitBounds(geo.bounds);
    drawStreets(map, geo);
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
  }, [geo]);
  useEffect(() => {
    const map = instance.current;
    if (!map || !result) return;
    const route = result[mode],
      snapped = result.snapped;
    const group = L.layerGroup().addTo(map);
    const lines = route.legs.map((l) => l.path.map((id) => geo.points[id]));
    const stroke = mode === 'optimized' ? '#5148e6' : '#cf6741';
    const opts: L.PolylineOptions = { interactive: false, lineCap: 'round', lineJoin: 'round' };
    L.polyline(lines, { ...opts, color: 'white', weight: 9, opacity: 0.94 }).addTo(group);
    L.polyline(lines, { ...opts, color: stroke, weight: 5.5 }).addTo(group);
    pins.current = [];
    for (const [position, i] of route.order.entries()) {
      if (position && i === 0) continue;
      const title = stops[i].name;
      const tip = document.createElement('span');
      tip.textContent = title;
      const marker = L.marker(geo.points[snapped[i].node], {
        icon: pin(position, false),
        title,
        alt: title,
        riseOnHover: true,
      }).bindTooltip(tip, { direction: 'top', offset: [0, -15] });
      marker.on('click', () => actions.current.select(i)).addTo(group);
      pins.current.push({ marker, position, i });
    }
    fit.current = () => {
      const bounds = L.latLngBounds([...lines.flat(), ...snapped.map((s) => geo.points[s.node])]);
      map.fitBounds(bounds, {
        paddingTopLeft: [48, 88],
        paddingBottomRight: [48, 72],
        maxZoom: 16.7,
        animate: false,
      });
    };
    fit.current();
    return () => {
      group.remove();
      pins.current = [];
      fit.current = () => {};
    };
  }, [geo, result, stops, mode]);
  useEffect(() => {
    for (const { marker, position, i } of pins.current) {
      marker.setIcon(pin(position, hot === i));
      marker.setZIndexOffset(hot === i ? 1000 : 0);
    }
  }, [hot, result, mode]);
  return (
    <>
      <div className={'map ' + (adding ? 'placing' : '')} ref={div} aria-label="Delivery map" />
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
