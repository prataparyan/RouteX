import { useState, useMemo, useRef, useEffect, type FormEvent, type ReactNode } from 'react';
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
  Play,
  FastForward,
  Moon,
  Sun,
  Repeat2,
  MoveRight,
  MapPinPlus,
  ArrowUpRight,
  TrendingDown,
  MapPinned,
} from 'lucide-react';
import Papa from 'papaparse';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/space-grotesk';
import {
  request as postRoute,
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
import SimulationPanel from './SimulationPanel.tsx';
import { eta, km, money } from './format.ts';
import { usePlayback } from './usePlayback.ts';
import './style.css';
import { EventForm, EventHistory, type Selection, timeDelta } from './EventForm.tsx';
import { dispatch, closestRoad, upcomingRoads, type Incident, type Snapshot } from './dispatch.ts';
import './events.css';

const dist = (n: number) => (n < 1000 ? Math.round(n) + ' m' : km(n));
const number = (s: string) => (String(s ?? '').trim() ? Number(s) : NaN);
const toStops = (rows: StopRow[]): Stop[] =>
  rows.map((r) => ({ name: r.name, lat: number(r.lat), lng: number(r.lng) }));
type Modal =
  | { kind: 'inject'; selected?: Selection }
  | { kind: 'history' }
  | { kind: 'edit'; point: Stop; index: number }
  | { kind: 'new'; point: Stop }
  | { kind: 'settings' }
  | { kind: 'import' }
  | { kind: 'reset' | 'compare' | 'export' };

const headings: Record<Modal['kind'], string> = {
  inject: 'Inject event',
  history: 'Event history',
  settings: 'Trip settings',
  new: 'New delivery',
  edit: 'Edit stop',
  import: 'Import stops',
  reset: 'Start a route',
  export: 'Export route',
  compare: 'Algorithm comparison',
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
  const [compact, collapse] = useState(false);
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem('routex-theme') === 'dark';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    try {
      localStorage.setItem('routex-theme', dark ? 'dark' : 'light');
    } catch {
      /* Theme still works for this session. */
    }
  }, [dark]);
  const [modal, show] = useState<Modal | null>(null),
    [hover, highlight] = useState<number | null>(null),
    [adding, place] = useState(false);
  const [previous, remember] = useState<Trip | null>(null),
    [problem, fail] = useState(''),
    [busy, working] = useState(false);
  const [picking, pick] = useState<Selection>();
  const { loop, speed, efficiency, price, service, start } = data;
  const request = useMemo(() => ({ stops: data.stops, loop }), [data.stops, loop]);
  const { result: base, error, retry, loading, prepare } = useResult(request);
  const playback = usePlayback(base, geo, data, !!modal || adding || busy || !!picking);
  const { scenario } = playback;
  const result = scenario?.result ?? base;
  const stops = scenario?.timeline.trip.stops ?? data.stops;
  const {
    player: { mode, auto },
    frame,
  } = playback;
  const route = result?.[mode];
  function run(target: RouteMode, compare = false) {
    place(false);
    pick(undefined);
    fail('');
    collapse(false);
    playback.start(target, compare);
  }
  const delivered = frame?.delivered ?? 0;
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (playback.player.phase === 'finished') collapse(false);
  }, [playback.player.phase]);
  useEffect(() => {
    const list = listRef.current;
    if (list && playback.player.phase === 'ready') list.scrollTop = 0;
    const target = list?.querySelector<HTMLElement>('.upcoming');
    if (list && target && list.scrollHeight > list.clientHeight) {
      const y = target.getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (y < 0 || y + target.offsetHeight > list.clientHeight)
        list.scrollTop += y - list.clientHeight / 2;
    }
  }, [delivered, mode, playback.player.phase]);
  const optimized = mode === 'optimized';
  const count = stops.length - 1;
  const delta = (result?.original.meters || 0) - (result?.optimized.meters || 0);
  const fuel = (n: number) => (n / 1000 / efficiency) * price;
  const savedPct = result?.original.meters ? (100 * delta) / result.original.meters : 0;
  const open = (next: Modal) => {
    place(false);
    fail('');
    pick(undefined);
    show(next);
  };
  const close = () => {
    show(null);
    fail('');
  };
  const edit = (index: number) =>
    scenario ? open({ kind: 'history' }) : open({ kind: 'edit', point: stops[index], index });
  const time = start.split(':').map(Number);
  const startMinutes = time[0] * 60 + time[1];
  const { timeline } = playback;
  const elapsed = (timeline?.seconds ?? 0) / 60;
  const snapshot: Snapshot | undefined =
    frame && timeline && route && result
      ? { frame, timeline, route, result, geo, scenario }
      : undefined;
  const eligible = useMemo(
    () =>
      snapshot && picking && picking.kind !== 'new'
        ? upcomingRoads(snapshot)
            .filter((r) => !(picking.kind === 'traffic' && r.slowed))
            .map((r) => r.road)
        : undefined,
    [picking, timeline],
  );
  function selectPoint({ lat, lng }: { lat: number; lng: number }) {
    if (!picking) return open({ kind: 'new', point: { name: '', lat, lng } });
    if (picking.kind === 'new')
      return open({ kind: 'inject', selected: { ...picking, point: [lat, lng] } });
    const road = closestRoad(geo, eligible ?? [], [lat, lng]);
    if (road === undefined) return fail('Click closer to a highlighted road.');
    open({ kind: 'inject', selected: { kind: picking.kind, road } });
  }
  async function inject(event: Incident) {
    if (!snapshot || busy) return;
    working(true);
    fail('');
    try {
      const next = await dispatch(snapshot, event, (body) => postRoute(JSON.stringify(body)));
      playback.reroute(next);
      collapse(false);
      highlight(null);
      close();
    } catch (err) {
      fail(message(err));
    } finally {
      working(false);
    }
  }
  function pickOnMap(selection: Selection) {
    close();
    pick(selection);
    if (window.innerWidth <= 800)
      document.querySelector('.canvas')?.scrollIntoView({ block: 'start' });
  }
  const impact = scenario?.changes.reduce((sum, c) => sum + c.seconds, 0) ?? 0;

  const journey = useMemo(
    () =>
      result && route && timeline
        ? route.order.map((i, pos) => ({
            ...stops[i],
            ...(!i && pos && !loop
              ? {
                  name: 'End of route',
                  lat: timeline.path.at(-1)![0],
                  lng: timeline.path.at(-1)![1],
                }
              : {}),
            index: i,
            position: pos,
            distance: route.legs[pos - 1]?.meters ?? 0,
            arrival: eta(startMinutes + (timeline.legs[pos - 1]?.arrival ?? 0) / 60),
            offset: !i && pos && !loop ? 0 : result.snapped[i].offset,
          }))
        : [],
    [result, route, timeline, stops, startMinutes, loop],
  );
  async function commit(next: Trip, view: RouteMode = mode) {
    working(true);
    try {
      if (next.stops !== stops || next.loop !== loop)
        await prepare({ stops: next.stops, loop: next.loop });
      remember(data);
      setData(next);
      pick(undefined);
      playback.reset(view);
      collapse(false);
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
    if (type === 'input') csv('stops.csv', data.stops);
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
            coordinates:
              !s.index && s.position && !loop
                ? [s.lng, s.lat]
                : [...geo.points[result.snapped[s.index].node]].reverse(),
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
    pick(undefined);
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
                pick(undefined);
                playback.reset();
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
          <button
            onClick={() => setDark(!dark)}
            aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            title={dark ? 'Light mode' : 'Dark mode'}
          >
            {dark ? <Sun /> : <Moon />}
          </button>
          <button
            className="outline"
            onClick={() => open({ kind: 'import' })}
            aria-label="Import CSV"
          >
            <Upload />
            <span>Import CSV</span>
          </button>
          <button
            className="primary"
            onClick={() => open({ kind: 'export' })}
            aria-label="Export route"
            disabled={!route}
          >
            <Download />
            <span>Export route</span>
          </button>
        </div>
      </nav>
      <main className={mode}>
        <aside>
          <header>
            <div>
              <h1>
                Route stops <em>{count}</em>
              </h1>
            </div>
            {scenario ? (
              <button
                className="outline"
                onClick={() => {
                  playback.reset();
                  pick(undefined);
                  collapse(false);
                }}
              >
                <X />
                End events
              </button>
            ) : (
              <button className="outline" onClick={add} disabled={count >= 50}>
                {adding ? <X /> : <Plus />}
                {adding ? 'Cancel' : 'Add stop'}
              </button>
            )}
          </header>
          <button
            className="settings"
            disabled={!!scenario}
            onClick={() => open({ kind: 'settings' })}
            aria-label="Trip settings"
            title="Trip settings"
          >
            <Clock3 /> {start} <i /> {loop ? <Repeat2 /> : <MoveRight />}{' '}
            {loop ? 'Round trip' : 'One way'} <SlidersHorizontal />
          </button>
          <div className="list" ref={listRef}>
            {journey.map((s, pos) => (
              <div
                key={s.position}
                className={
                  'stop ' +
                  (hover === s.index ? 'highlighted ' : '') +
                  (pos && pos <= delivered
                    ? 'completed'
                    : frame?.leg && pos === delivered + 1
                      ? 'upcoming'
                      : '')
                }
                onMouseEnter={() => highlight(s.index)}
                onMouseLeave={() => highlight(null)}
              >
                <button className="entry" onClick={() => edit(s.index)}>
                  <div className={'number ' + (!s.index ? 'warehouse' : '')}>
                    {!s.index ? <Warehouse /> : pos <= delivered ? <Check /> : pos}
                  </div>
                  <div className="detail">
                    <strong>
                      {!s.index && pos ? (loop ? 'Return to hub' : 'End of route') : s.name}
                    </strong>
                    <small>
                      {scenario?.priority.includes(stops[s.index]) && pos > delivered ? (
                        <b className="urgent">Urgent · </b>
                      ) : null}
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
            {scenario ? (
              <>
                <button className="primary" onClick={() => open({ kind: 'history' })}>
                  <Clock3 />
                  Event history ({scenario.changes.length}) <ArrowRight />
                </button>
                <p>Simulation only · Saved plan unchanged</p>
              </>
            ) : (
              <>
                <button
                  className="primary"
                  disabled={!route}
                  onClick={() => open({ kind: 'compare' })}
                >
                  <ChartNoAxesColumn /> Compare algorithms <ArrowRight />
                </button>
                <p>
                  {optimized
                    ? result?.exact
                      ? 'Dijkstra + Held–Karp'
                      : 'Dijkstra + 2-opt'
                    : 'Use the arrows to change the input order'}
                </p>
              </>
            )}
          </div>
        </aside>
        <section className="workspace">
          <div className="canvas">
            <div className="mapArea">
              <StreetMap
                geo={geo}
                dark={dark}
                timeline={playback.timeline}
                frame={frame}
                running={playback.running}
                compact={compact}
                result={result}
                stops={stops}
                mode={mode}
                hot={hover}
                select={edit}
                add={selectPoint}
                disruptions={scenario?.disruptions}
                priority={scenario?.priority}
                eligible={eligible}
                adding={adding || !!picking}
              />
              {picking ? (
                <button
                  className="pickHint"
                  onClick={() => open({ kind: 'inject', selected: picking })}
                >
                  <MapPin />
                  {problem ||
                    (picking.kind === 'new'
                      ? 'Choose a delivery location'
                      : 'Choose a highlighted road')}{' '}
                  <X />
                </button>
              ) : (
                <>
                  <div className="switch">
                    <div>
                      {(['original', 'optimized'] as const).map((target) => (
                        <button
                          key={target}
                          disabled={!route || !count}
                          className={target === mode ? 'active' : ''}
                          aria-pressed={target === mode}
                          onClick={() => run(target)}
                          title={'Play ' + target + ' route'}
                        >
                          <Play fill="currentColor" />
                          {target === 'optimized' ? 'Optimized' : 'Original'}
                        </button>
                      ))}
                    </div>
                    <button
                      disabled={!route || !count}
                      className={'auto' + (auto ? ' comparing' : '')}
                      aria-pressed={auto}
                      onClick={() => run('original', true)}
                    >
                      <FastForward fill="currentColor" /> Auto Compare
                    </button>
                  </div>
                  {adding ? (
                    <button className="hint" onClick={() => place(false)}>
                      <MapPin />
                      Select a point on the map <X />
                    </button>
                  ) : (
                    !scenario && (
                      <button
                        disabled={count >= 50}
                        className="onmap"
                        title="Add stop on map"
                        aria-label="Add stop on map"
                        onClick={add}
                      >
                        <MapPinPlus />
                      </button>
                    )
                  )}
                  {!adding && route && !!count && (
                    <div className="legend">
                      <i />
                      {scenario ? 'Replanned' : optimized ? 'Optimized' : 'Original'}
                      {frame && (
                        <>
                          <i />
                          Travelled
                        </>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
            {!adding && !picking && result && (
              <SimulationPanel
                playback={playback}
                inject={() => open({ kind: 'inject' })}
                history={() => open({ kind: 'history' })}
                result={result}
                startMinutes={startMinutes}
                compact={compact}
                collapse={() => collapse(!compact)}
              />
            )}
          </div>
          <div className="metrics">
            <div>
              <span>
                <Route />
                Total distance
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
                Est. fuel cost
              </span>
              <b>{route ? money(fuel(route.meters)) : '—'}</b>
            </div>
            <button
              className={scenario && impact > 0.5 ? 'delayed' : undefined}
              onClick={() => open({ kind: scenario ? 'history' : 'compare' })}
              disabled={!route}
            >
              <span>
                {scenario ? <Clock3 /> : <TrendingDown />}
                {scenario ? 'Trip time change' : optimized ? 'Distance saved' : 'Possible saving'}
              </span>
              <b>
                {scenario ? timeDelta(impact) : savedPct.toFixed(1) + '%'} <ArrowUpRight />
              </b>
            </button>
          </div>
        </section>
      </main>
      {modal && (
        <Dialog
          title={headings[modal.kind]}
          close={() => {
            if (!busy) close();
          }}
        >
          {modal.kind === 'inject' && snapshot && (
            <EventForm
              snapshot={snapshot}
              selected={modal.selected}
              start={startMinutes}
              busy={busy}
              apply={inject}
              pick={pickOnMap}
              resetError={() => fail('')}
            />
          )}
          {modal.kind === 'history' && scenario && (
            <EventHistory scenario={scenario} start={startMinutes} />
          )}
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
                disabled={!count}
                onClick={() => {
                  if (count) run(optimized ? 'original' : 'optimized');
                  close();
                }}
              >
                Simulate {optimized ? 'original' : 'optimized'} route <ArrowRight />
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
              <button className="block" onClick={() => commit({ ...data, stops: [data.stops[0]] })}>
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
