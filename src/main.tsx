import { useState, type FormEvent, type ReactNode } from 'react';
import type { Feature, LineString, Point } from 'geojson';
import type { RouteMode, RouteResult, Stop, StreetData } from '../shared.ts';
import { createRoot } from 'react-dom/client';
import {
  ArrowRight,
  ArrowUp,
  ArrowDown,
  ChartNoAxesColumn,
  Check,
  ChevronRight,
  Clock3,
  Download,
  Fuel,
  MapPin,
  Plus,
  RotateCcw,
  Route,
  SlidersHorizontal,
  Trash2,
  Undo2,
  Upload,
  Warehouse,
  X,
  Waypoints,
  TrendingDown,
  MapPinned,
} from 'lucide-react';
import Papa from 'papaparse';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/space-grotesk';
import {
  useDialog,
  useResult,
  useStore,
  parseCSV,
  csv,
  download,
  message,
  type StopRow,
  type Trip,
} from './utils.ts';
import StreetMap from './StreetMap.tsx';
import './style.css';

const km = (n: number) => (n / 1000).toFixed(2) + ' km';
const dist = (n: number) => (n < 1000 ? Math.round(n) + ' m' : km(n));
const money = (n: number) => '₹' + n.toFixed(1);
const eta = (n: number) => {
  const t = Math.round(n);
  return (
    [Math.floor(t / 60) % 24, t % 60].map((x) => String(x).padStart(2, '0')).join(':') +
    (t >= 1440 ? ' +' + Math.floor(t / 1440) + 'd' : '')
  );
};
const number = (s: string) => (String(s ?? '').trim() ? Number(s) : NaN);
const toStops = (rows: StopRow[]): Stop[] =>
  rows.map((r) => ({ name: r.name, lat: number(r.lat), lng: number(r.lng) }));
type Modal =
  | { kind: 'edit'; point: Stop; index: number }
  | { kind: 'new'; point: Stop }
  | { kind: 'settings' }
  | { kind: 'import' }
  | { kind: 'reset' | 'compare' | 'export' };

const headings: Record<Modal['kind'], string> = {
  settings: 'Trip settings',
  new: 'New delivery',
  edit: 'Edit stop',
  import: 'Import stops',
  reset: 'Start a route',
  export: 'Export route',
  compare: 'Route comparison',
};
const exportsList = [
  ['route', 'Itinerary CSV'],
  ['map', 'Route GeoJSON'],
  ['input', 'Original stops CSV'],
] as const;

function comparison(result: RouteResult) {
  const rows: [string, number][] = [
    ['Original order', result.original.meters],
    ['Nearest neighbour', result.nearestMeters],
    ['Best of two 2-opt runs', result.twoOptMeters],
  ];
  if (result.exact) rows.push(['Held–Karp', result.optimized.meters]);
  return rows;
}

function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <dialog {...useDialog(close)} aria-label={title}>
      <div className="dialog">
        <header>
          <h2>{title}</h2>
          <button aria-label="Close" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
function App({ geo, defaults }: { geo: StreetData; defaults: Trip }) {
  const [data, setData, saved] = useStore('routex-' + geo.date, defaults);
  const [mode, setMode] = useState<RouteMode>('optimized'),
    [modal, show] = useState<Modal | null>(null),
    [hover, highlight] = useState<number | null>(null),
    [adding, place] = useState(false);
  const [previous, remember] = useState<Trip | null>(null),
    [problem, fail] = useState(''),
    [busy, working] = useState(false);
  const { stops, loop, speed, efficiency, price, service, start } = data;
  const { result, error, retry, loading, prepare } = useResult({ stops, loop });
  const route = result?.[mode];
  const optimized = mode === 'optimized';
  const count = stops.length - 1;
  const delta = (result?.original.meters || 0) - (result?.optimized.meters || 0);
  const fuel = (n: number) => (n / 1000 / efficiency) * price;
  const savedPct = result?.original.meters ? (100 * delta) / result.original.meters : 0;
  const open = (next: Modal) => {
    place(false);
    fail('');
    show(next);
  };
  const close = () => {
    show(null);
    fail('');
  };
  const edit = (index: number) => open({ kind: 'edit', point: stops[index], index });
  const time = start.split(':').map(Number);
  const startMinutes = time[0] * 60 + time[1];
  let elapsed = 0;
  const journey =
    result && route
      ? route.order.map((i, pos) => {
          const leg = route.legs[pos - 1];
          elapsed += ((leg?.meters || 0) * 0.06) / speed;
          const entry = {
            ...stops[i],
            index: i,
            position: pos,
            distance: leg?.meters || 0,
            arrival: eta(startMinutes + elapsed),
            offset: result.snapped[i].offset,
          };
          if (i !== 0) elapsed += service;
          return entry;
        })
      : [];
  async function commit(next: Trip, view: RouteMode = mode) {
    working(true);
    try {
      if (next.stops !== stops || next.loop !== loop)
        await prepare({ stops: next.stops, loop: next.loop });
      remember(data);
      setData(next);
      setMode(view);
      highlight(null);
      close();
    } catch (err) {
      fail(message(err));
    } finally {
      working(false);
    }
  }
  const change = (update: Partial<Trip>) => commit({ ...data, ...update });
  function move(index: number, step: -1 | 1) {
    const next = [...stops];
    [next[index], next[index + step]] = [next[index + step], next[index]];
    change({ stops: next });
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!modal) return;
    const f = new FormData(e.currentTarget),
      num = (k: string) => Number(f.get(k));
    try {
      if (modal.kind === 'import') {
        const rows = await parseCSV(f.get('stops'), 51);
        return commit({ ...data, stops: toStops(rows) }, 'optimized');
      }
      if (modal.kind === 'settings')
        return change({
          start: String(f.get('start') ?? ''),
          loop: f.has('loop'),
          speed: num('speed'),
          service: num('service'),
          price: num('price'),
          efficiency: num('efficiency'),
        });
      const entry = { name: String(f.get('name') ?? '').trim(), lat: num('lat'), lng: num('lng') };
      if (modal.kind === 'new') return change({ stops: [...stops, entry] });
      if (modal.kind === 'edit')
        return change({ stops: stops.map((s, i) => (i === modal.index ? entry : s)) });
    } catch (err) {
      fail(message(err));
    }
  }
  function exportFile(type: (typeof exportsList)[number][0]) {
    if (!route || !result) return;
    if (type === 'input') csv('stops.csv', stops);
    if (type === 'route')
      csv(
        'itinerary.csv',
        journey.map((s) => ({
          sequence: s.position,
          name: s.name,
          arrival: s.arrival,
          leg_meters: Math.round(s.distance),
          lat: s.lat,
          lng: s.lng,
          snap_meters: s.offset,
        })),
      );
    if (type === 'map') {
      const features: Feature<LineString | Point>[] = route.legs
        .filter((l) => l.path.length > 1)
        .map<Feature<LineString>>((l) => ({
          type: 'Feature',
          properties: { meters: l.meters },
          geometry: {
            type: 'LineString',
            coordinates: l.path.map((n) => [...geo.points[n]].reverse()),
          },
        }));
      for (const s of journey)
        features.push({
          type: 'Feature',
          properties: { name: s.name, sequence: s.position, arrival: s.arrival },
          geometry: {
            type: 'Point',
            coordinates: [...geo.points[result.snapped[s.index].node]].reverse(),
          },
        });
      download(
        'route.geojson',
        JSON.stringify({ type: 'FeatureCollection', attribution: geo.attribution, features }),
        'application/geo+json',
      );
    }
    close();
  }
  const add = () => {
    place(!adding);
    if (!adding && window.innerWidth < 800) window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const location =
    geo.labels?.[0]?.[0] === 'Indiranagar' ? 'Indiranagar, Bengaluru' : 'Offline road network';
  return (
    <>
      <nav>
        <div className="logo">
          <img src="/mark.svg" alt="" />
          Route<span>X</span>
        </div>
        <div className="city">
          <MapPin />
          {location}
        </div>
        <div className="navtools">
          {previous && (
            <button
              title="Undo last change"
              aria-label="Undo last change"
              onClick={() => {
                setData(previous);
                remember(null);
                place(false);
              }}
            >
              <Undo2 />
            </button>
          )}
          <button
            title="Reset or start new"
            aria-label="Reset or start new"
            onClick={() => open({ kind: 'reset' })}
          >
            <RotateCcw />
          </button>
          <button onClick={() => open({ kind: 'settings' })} aria-label="Trip settings">
            <SlidersHorizontal />
            <span>Settings</span>
          </button>
          <button onClick={() => open({ kind: 'import' })} aria-label="Import CSV">
            <Upload />
            <span>Import CSV</span>
          </button>
          <button
            className="lime"
            onClick={() => open({ kind: 'export' })}
            aria-label="Export route"
            disabled={!route}
          >
            <Download />
            <span>Export route</span>
          </button>
        </div>
      </nav>
      <main>
        <aside>
          <header>
            <div>
              <h1>
                Route stops <em>{count}</em>
              </h1>
              <p>
                {loop ? 'Round trip' : 'One way'} · Depart {start}
              </p>
            </div>
            <button className="outline" onClick={add} disabled={count >= 50}>
              {adding ? <X /> : <Plus />}
              {adding ? 'Cancel' : 'Add stop'}
            </button>
          </header>
          <div className="list">
            {journey.map((s, pos) => (
              <div
                key={s.position}
                className={'stop ' + (hover === s.index ? 'highlighted' : '')}
                onMouseEnter={() => highlight(s.index)}
                onMouseLeave={() => highlight(null)}
              >
                <button className="entry" onClick={() => edit(s.index)}>
                  <div className={'number ' + (!s.index ? 'warehouse' : '')}>
                    {!s.index ? <Warehouse /> : pos}
                  </div>
                  <div className="detail">
                    <strong>{!s.index && pos ? 'Return to hub' : s.name}</strong>
                    <small>
                      {pos
                        ? dist(s.distance) + ' · ' + (!s.index ? 'Finish' : service + ' min drop')
                        : 'Starting point'}
                    </small>
                  </div>
                  <time>{s.arrival}</time>
                  <ChevronRight />
                </button>
                {!optimized && s.index !== 0 && (
                  <div className="arrows">
                    <button
                      title="Move up"
                      disabled={s.index === 1}
                      onClick={() => move(s.index, -1)}
                    >
                      <ArrowUp />
                    </button>
                    <button
                      title="Move down"
                      disabled={s.index === count}
                      onClick={() => move(s.index, 1)}
                    >
                      <ArrowDown />
                    </button>
                  </div>
                )}
              </div>
            ))}
            {!saved && <p className="error">Browser storage unavailable. Export to save.</p>}
            {error && (
              <p className="error">
                {error}
                <button onClick={retry}>Retry</button>
              </p>
            )}
            {loading && <p role="status">Computing paths…</p>}
          </div>
          <div className="bottom">
            <button
              className="primary"
              disabled={!route}
              onClick={() => (optimized ? open({ kind: 'compare' }) : setMode('optimized'))}
            >
              {optimized ? <ChartNoAxesColumn /> : <Waypoints />}
              {optimized ? 'Compare routes' : 'Optimize route'}
              <ArrowRight />
            </button>
            <p>
              {optimized
                ? result?.exact
                  ? 'Dijkstra + Held–Karp'
                  : 'Dijkstra + 2-opt'
                : 'Use the arrows to change the input order'}
            </p>
          </div>
        </aside>
        <section className="workspace">
          <div className="canvas">
            <StreetMap
              geo={geo}
              result={result}
              stops={stops}
              mode={mode}
              hot={hover}
              select={edit}
              add={({ lat, lng }) => open({ kind: 'new', point: { lat, lng, name: '' } })}
              adding={adding}
            />
            <div className="switch">
              <button className={optimized ? 'active' : ''} onClick={() => setMode('optimized')}>
                <Waypoints /> Optimized
              </button>
              <button className={!optimized ? 'active' : ''} onClick={() => setMode('original')}>
                Original
              </button>
            </div>
            {adding ? (
              <button className="hint" onClick={() => place(false)}>
                <MapPin />
                Select a point on the map <X />
              </button>
            ) : (
              <button
                disabled={count >= 50}
                className="onmap"
                title="Add stop on map"
                aria-label="Add stop on map"
                onClick={add}
              >
                <Plus />
                <MapPin />
              </button>
            )}
          </div>
          <div className="metrics">
            <div>
              <span>
                <Route />
                Distance
              </span>
              <b>{route ? km(route.meters) : '—'}</b>
            </div>
            <div>
              <span>
                <Clock3 />
                Est. duration
              </span>
              <b>{route ? Math.round(elapsed) + ' min' : '—'}</b>
            </div>
            <div>
              <span>
                <Fuel />
                Fuel cost
              </span>
              <b>{route ? money(fuel(route.meters)) : '—'}</b>
            </div>
            <button onClick={() => open({ kind: 'compare' })} disabled={!route}>
              <span>
                <TrendingDown />
                {optimized ? 'Distance saved' : 'Potential saving'}
              </span>
              <b>
                {savedPct.toFixed(1)}% <small>{km(delta)}</small>
              </b>
            </button>
          </div>
        </section>
      </main>
      {modal && (
        <Dialog title={headings[modal.kind]} close={close}>
          {(modal.kind === 'settings' ||
            modal.kind === 'import' ||
            modal.kind === 'new' ||
            modal.kind === 'edit') && (
            <form onSubmit={submit}>
              {modal.kind === 'settings' ? (
                <>
                  <div className="fields">
                    <label>
                      Departure
                      <input name="start" required type="time" defaultValue={start} />
                    </label>
                    {(
                      [
                        ['speed', 'Average speed (km/h)', speed, 1, 150],
                        ['service', 'Minutes per drop', service, 0, 180],
                        ['efficiency', 'Mileage (km/L)', efficiency, 1, 200],
                        ['price', 'Fuel price (₹/L)', price, 0, 1000],
                      ] as const
                    ).map(([name, title, value, min, max]) => (
                      <label key={name}>
                        {title}
                        <input
                          name={name}
                          type="number"
                          defaultValue={value}
                          min={min}
                          max={max}
                          required
                          step={name === 'service' ? 1 : 0.1}
                        />
                      </label>
                    ))}
                  </div>
                  <label className="check">
                    <input name="loop" type="checkbox" defaultChecked={loop} />
                    Return to depot
                  </label>
                  <p>
                    Travel time and fuel costs are estimates. This offline model uses road lengths
                    and one-way tags. It excludes traffic and turn restrictions.
                  </p>
                </>
              ) : modal.kind === 'import' ? (
                <>
                  <p>
                    Import up to 51 rows for the offline area. The first row is your depot. This
                    replaces your current stops.
                  </p>
                  <a href="/stops.csv" download>
                    Download sample CSV
                  </a>
                  <label>
                    CSV with name, lat, lng
                    <input type="file" accept=".csv" name="stops" required />
                  </label>
                </>
              ) : (
                <>
                  <label>
                    {modal.kind === 'edit' && modal.index === 0 ? 'Depot' : 'Stop'} name
                    <input
                      autoFocus
                      name="name"
                      required
                      maxLength={65}
                      placeholder="e.g. Corner Cafe"
                      defaultValue={modal.point.name}
                    />
                  </label>
                  <div className="fields">
                    {(['lat', 'lng'] as const).map((k) => (
                      <label key={k}>
                        {k === 'lat' ? 'Latitude' : 'Longitude'}
                        <input
                          name={k}
                          required
                          step="any"
                          type="number"
                          defaultValue={modal.point[k].toFixed(7)}
                        />
                      </label>
                    ))}
                  </div>
                  <p>
                    {modal.kind === 'edit'
                      ? 'Road connection is ' +
                        result?.snapped[modal.index].offset +
                        ' m from this point. '
                      : ''}
                    Distances use the closest connected road vertex.
                  </p>
                </>
              )}
              <div className="foot">
                {modal.kind === 'edit' && modal.index > 0 && (
                  <button
                    type="button"
                    className="remove"
                    disabled={busy}
                    onClick={() => change({ stops: stops.filter((_, i) => i !== modal.index) })}
                  >
                    <Trash2 />
                    Remove
                  </button>
                )}
                <button className="primary" disabled={busy}>
                  <Check />
                  {modal.kind === 'import'
                    ? 'Import stops'
                    : modal.kind === 'new'
                      ? 'Add delivery'
                      : 'Save changes'}
                </button>
              </div>
            </form>
          )}
          {modal.kind === 'compare' && result && (
            <>
              <p>Same stops and depot, measured on the same directed road network.</p>
              {comparison(result).map(([key, val]) => (
                <div className="measure" key={key}>
                  <div>
                    {key}
                    <b>{km(val)}</b>
                  </div>
                  <progress
                    value={val}
                    max={Math.max(1, result.nearestMeters, result.original.meters)}
                  />
                </div>
              ))}
              <h3>
                {km(delta)} shorter · {money(fuel(delta))} estimated fuel savings
              </h3>
              <p>
                {result.exact
                  ? 'Up to 12 deliveries, dynamic programming finds the shortest order on this graph.'
                  : 'Above 12 deliveries, 2-opt improves both the original and nearest-neighbour orders. The shorter result may still be suboptimal.'}{' '}
                Stops snap to connected road vertices. Routes are for planning only.
              </p>
              <button
                className="primary"
                onClick={() => {
                  setMode(optimized ? 'original' : 'optimized');
                  close();
                }}
              >
                View {optimized ? 'original' : 'optimized'} route <ArrowRight />
              </button>
            </>
          )}
          {modal.kind === 'export' &&
            exportsList.map(([type, label]) => (
              <button key={type} className="block" onClick={() => exportFile(type)}>
                {label}
                <Download />
              </button>
            ))}
          {modal.kind === 'reset' && (
            <>
              <p>Replace your current stops. You can undo one change.</p>
              <button className="block" onClick={() => commit({ ...data, stops: [stops[0]] })}>
                Keep depot only <MapPinned />
              </button>
              <button className="block" onClick={() => commit(defaults, 'optimized')}>
                Restore sample route <RotateCcw />
              </button>
            </>
          )}
          {problem && (
            <p role="alert" className="error">
              {problem}
            </p>
          )}
        </Dialog>
      )}
    </>
  );
}
const root = createRoot(document.getElementById('root')!);
async function init() {
  const geo: StreetData = await (await fetch('/streets.json')).json();
  const stops = toStops(
    Papa.parse<StopRow>(await (await fetch('/stops.csv')).text(), {
      header: true,
      skipEmptyLines: true,
    }).data,
  );
  root.render(
    <App
      geo={geo}
      defaults={{
        stops,
        loop: true,
        speed: 22,
        service: 3,
        start: '09:00',
        efficiency: 14,
        price: 102,
      }}
    />,
  );
}
init().catch(() => root.render(<p>Could not load the offline street data. Refresh to retry.</p>));
