import { IncidentHistory, IncidentReport } from './IncidentHistory.tsx';
import { currentConditions, routeVersion, type Issue } from './incidents.ts';
import { DispatchBoard, NextOffer } from './Offers.tsx';
import {
  lazy,
  Suspense,
  useState,
  useMemo,
  useRef,
  useEffect,
  type FormEvent,
  type ReactNode,
} from 'react';
import type { Feature, LineString, Point } from 'geojson';
import type { RouteMode, RouteResult, Stop, StreetData } from '../shared.ts';
import { createRoot } from 'react-dom/client';
import {
  Truck,
  Package,
  Weight,
  UserRound,
  ClipboardCheck,
  ArrowRight,
  ArrowUp,
  ArrowDown,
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
import {
  dispatch,
  closestRoad,
  upcomingRoads,
  trafficRoads,
  type Incident,
  type Snapshot,
} from './dispatch.ts';
import './events.css';

const dist = (n: number) => (n < 1000 ? Math.round(n) + ' m' : km(n));
import { useAssignment } from './useAssignment.ts';
import { packageStatus, hasActive, poolTotals, type Command } from './matching.ts';
import {
  Activity,
  Roles,
  VehicleForm,
  WarehousePanel,
  PartnerPanel,
  DeliveryPanel,
} from './Delivery.tsx';
import {
  toStops,
  totalLoad,
  missingWeights,
  kg,
  vehicleError,
  history,
  complete,
  validWeight,
} from './manifest.ts';

import { TripPlanner, RiderSummary } from './TripPlanner.tsx';
import { PriorityForm } from './PriorityForm.tsx';
import { priorityIds } from './priority.ts';
import { RoundReview } from './RoundReview.tsx';
import { HandOver, AttemptHistory, TripReport } from './Handover.tsx';
import { stopStatus, type Outcome } from './attempts.ts';
import { waitingSeconds } from './simulation.ts';
import './delivery.css';
import './planning.css';

const IssueForm = lazy(() => import('./Issues.tsx').then((m) => ({ default: m.IssueForm })));
const RepairDialog = lazy(() => import('./Issues.tsx').then((m) => ({ default: m.RepairDialog })));
type Modal =
  | {
      kind:
        | 'dispatch'
        | 'repair'
        | 'incidents'
        | 'priority'
        | 'attempts'
        | 'report'
        | 'activity'
        | 'riders'
        | 'release'
        | 'vehicle'
        | 'start';
    }
  | { kind: 'trips'; offerId: string }
  | { kind: 'confirm'; handover: string }
  | { kind: 'details'; index: number }
  | { kind: 'inject' | 'issue'; selected?: Selection }
  | { kind: 'history' }
  | { kind: 'edit'; point: Stop; index: number }
  | { kind: 'new'; point: Stop }
  | { kind: 'settings' }
  | { kind: 'import'; append?: boolean; poolId?: string; count?: number }
  | { kind: 'reset' | 'compare' | 'export' };

const headings: Record<Modal['kind'], string> = {
  issue: 'Report an issue',
  repair: 'Repair in progress',
  incidents: 'Incident history',
  trips: 'Multi-trip plan',
  dispatch: 'Dispatch overview',
  priority: 'Customer priority',
  activity: 'Batch activity',
  attempts: 'Attempt history',
  report: 'Trip report',
  riders: 'Switch rider',
  release: 'Release batch?',
  vehicle: 'Vehicle settings',
  start: 'Start deliveries',
  confirm: 'Confirm handover',
  details: 'Stop details',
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
  const [draft, setData, saved] = useStore('routex-' + geo.date, defaults);
  const matching = useAssignment('routex-pool-' + geo.date);
  const { job, partner, stored, role, pool, profile, suggested, offer, remaining } = matching;
  const ticket = matching.match?.ticket;
  const held =
    !matching.match?.standby &&
    partner &&
    !job &&
    !remaining.length &&
    !!matching.match?.held.length;
  const shown = useMemo(
    () =>
      held && matching.match
        ? matching.match.held
            .flatMap((batch) => batch.ids)
            .filter((i) => !matching.excluded?.includes(i))
        : remaining,
    [matching.match, held, remaining, matching.excluded],
  );
  const openTrip = useMemo(
    () =>
      pool
        ? {
            ...pool.trip,
            stops: [pool.trip.stops[0], ...shown.map((id) => pool.trip.stops[id])],
          }
        : draft,
    [pool, shown, draft],
  );
  const data = partner ? (job?.trip ?? suggested ?? openTrip) : (pool?.trip ?? draft);
  const canEdit = !partner && !pool;
  const stats = pool && poolTotals(pool);
  const statuses = useMemo<string[] | undefined>(
    () =>
      !pool
        ? undefined
        : !partner
          ? pool.trip.stops.map((_, i) => packageStatus(pool, i))
          : !job && !offer
            ? openTrip.stops.map(() => (held ? 'One trip' : 'Available'))
            : undefined,
    [pool, partner, job, offer, openTrip, held],
  );
  const [notice, notify] = useState('');
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => notify(''), 2800);
    return () => clearTimeout(t);
  }, [notice]);

  const active = partner && job?.order ? job : undefined;
  const canDrive = partner && !!job && !vehicleError(data);
  const missing = missingWeights(data.stops);
  const load = totalLoad(data.stops);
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
  const { loop, speed, service, start } = data;
  const request = useMemo(() => ({ stops: data.stops, loop }), [data.stops, loop]);
  const { result: base, error, retry, loading, prepare } = useResult(request);
  const playback = usePlayback(
    base,
    geo,
    data,
    !!modal || adding || busy || !!picking,
    partner ? 'optimized' : 'original',
    active,
    partner && !active ? job?.id : undefined,
    matching.offset,
  );
  useEffect(() => {
    if (partner) {
      if (!active) playback.restorePreview();
      place(false);
      highlight(null);
      pick(undefined);
      collapse(false);
    }
  }, [partner, job?.id, !!active]);
  function switchTo(next: boolean) {
    if (next === partner) return;
    playback.reset(next ? 'optimized' : 'original');
    notify('');
    place(false);
    pick(undefined);
    highlight(null);
    collapse(false);
    fail('');
    show(null);
    role(next);
    if (window.innerWidth <= 800) window.scrollTo(0, 0);
  }
  const { scenario } = playback;
  const result = playback.result;
  const stops = playback.timeline?.trip.stops ?? data.stops;
  const returns = playback.timeline?.trip.loop ?? loop;
  const {
    player: { mode, auto },
  } = playback;
  const { timeline, frame, waiting, review } = playback;
  const priorities = useMemo(
    () =>
      active ? priorityIds(active, frame?.visited ?? 0).map((id) => stops[id]) : scenario?.priority,
    [active, frame?.visited, stops, scenario],
  );
  const nextId = frame?.leg?.stop ?? 0;
  const detailIndex = modal?.kind === 'details' ? modal.index : 0;
  const assignedBatch =
    !partner && detailIndex ? pool?.batches.find((b) => b.ids.includes(detailIndex)) : undefined;
  const handover =
    waiting && result && frame
      ? [active?.id ?? 'preview', mode, frame.visited, nextId, playback.player.phase].join('/')
      : '';
  function askForConfirmation() {
    if (handover) open({ kind: 'confirm', handover });
  }
  // Closing the dialog leaves the vehicle stopped. Only a new handover
  // opens it automatically, so the rider can inspect the map in between.
  useEffect(() => {
    if (!handover) {
      show((current) => (current?.kind === 'confirm' ? null : current));
      return;
    }
    collapse(false);
    notify('');
    askForConfirmation();
  }, [handover]);
  useEffect(() => {
    if (modal?.kind === 'details' || modal?.kind === 'start' || modal?.kind === 'release')
      show(null);
  }, [job?.id, job?.attempts?.length, job?.returned, !!active, pool?.id, offer?.ids.join(',')]);

  const route = result?.[mode];
  function run(target: RouteMode, compare = false) {
    place(false);
    pick(undefined);
    fail('');
    collapse(false);
    if (canDrive && !active) playback.start(target, compare);
  }
  const visited = frame?.visited ?? 0;
  const done = playback.player.phase === 'finished';
  function reviewNext() {
    if (active?.planned && ticket && remaining.length && profile)
      open({ kind: 'trips', offerId: ticket.offerId });
    else close();
    matching.another();
    playback.reset('optimized');
  }
  const showReport = () => open({ kind: done ? 'report' : 'attempts' });
  useEffect(() => {
    if (done && timeline?.attempts.length) open({ kind: 'report' });
  }, [done]);
  useEffect(() => {
    if (playback.repair) {
      open({ kind: 'repair' });
      collapse(false);
    } else show((m) => (m?.kind === 'repair' ? null : m));
  }, [active?.id, playback.repair?.timestamp]);
  const drift = playback.repair
    ? Math.floor(playback.downtime)
    : review
      ? Math.floor(waitingSeconds(playback.player))
      : waiting && frame?.leg
        ? Math.floor(frame.elapsed - frame.leg.departure)
        : 0;
  const listState = useMemo(
    () => stops.map((_, i) => stopStatus(timeline?.attempts ?? [], i, done)),
    [stops, timeline, done],
  );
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
  }, [visited, mode, playback.player.phase]);
  const optimized = mode === 'optimized';
  const count = stops.length - 1;
  const delta = (base?.original.meters || 0) - (base?.optimized.meters || 0);
  const costDifference = playback.plans
    ? playback.plans.original.cost - playback.plans.optimized.cost
    : 0;
  const savedPct = base?.original.meters ? (100 * delta) / base.original.meters : 0;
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
    !canEdit
      ? open({ kind: 'details', index })
      : open({ kind: 'edit', point: stops[index], index });
  const time = start.split(':').map(Number);
  const startMinutes = time[0] * 60 + time[1];
  const elapsed = ((timeline?.seconds ?? 0) + drift) / 60;
  const snapshot: Snapshot | undefined =
    frame && timeline && route && result
      ? { frame, timeline, route, result, geo, scenario }
      : undefined;
  const eligible = useMemo(
    () =>
      snapshot && picking
        ? (picking.kind === 'traffic'
            ? trafficRoads(snapshot, active?.disruptions)
            : upcomingRoads(snapshot)
          ).map((r) => r.road)
        : undefined,
    [picking, timeline, active?.disruptions],
  );
  function selectPoint({ lat, lng }: { lat: number; lng: number }) {
    if (partner && !picking) return;
    if (!picking) return open({ kind: 'new', point: { name: '', lat, lng } });
    const road = closestRoad(geo, eligible ?? [], [lat, lng]);
    if (road === undefined) return fail('Click closer to a highlighted road.');
    open({ kind: active ? 'issue' : 'inject', selected: { ...picking, road } });
  }
  async function inject(event: Incident) {
    if (!snapshot || busy) return;
    working(true);
    fail('');
    try {
      // On leaving the automated benchmark, carry its completed visits into
      // the interactive preview so they stay in the history and payload model.
      const t = snapshot.timeline;
      const source = auto
        ? {
            ...snapshot,
            timeline: {
              ...t,
              attempts: t.legs.slice(0, snapshot.frame.visited).map((l) => ({
                stop: l.stop,
                outcome: 'delivered' as const,
                wait: l.rawDeparture - l.rawArrival,
              })),
            },
          }
        : snapshot;
      const next = await dispatch(source, event, (body) => postRoute(JSON.stringify(body)));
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
  const hasIncidents = !!active?.incidents?.length;
  const changes = scenario?.changes ?? active?.incidents ?? active?.requests;
  const impact = changes?.reduce((sum, c) => sum + c.seconds, playback.downtime) ?? 0;

  const journey = useMemo(
    () =>
      result && route && timeline
        ? route.order.map((i, pos) => ({
            ...stops[i],
            ...(!i && pos && !returns
              ? {
                  name: 'End of route',
                  lat: timeline.path.at(-1)![0],
                  lng: timeline.path.at(-1)![1],
                }
              : {}),
            index: i,
            position: pos,
            distance: route.legs[pos - 1]?.meters ?? 0,
            arrival:
              pos > timeline.blockedFrom
                ? 'On hold'
                : eta(
                    startMinutes +
                      ((timeline.legs[pos - 1]?.arrival ?? 0) +
                        (pos > visited + (review || playback.repair ? 0 : 1) ? drift : 0)) /
                        60,
                  ),
            state: listState[i],
            deferred:
              listState[i] === 'Reattempt' &&
              timeline.attempts.slice(timeline.rounds.at(-1)?.from ?? 0).some((a) => a.stop === i),
            packageNumber: timeline.packages.indexOf(i) + 1,
            visible: !i || route.order.lastIndexOf(i) === pos,
            success:
              !!i &&
              (listState[i] === 'Delivered' ||
                (!timeline.attempts.length && pos <= (frame?.delivered ?? 0))),
            offset: !i && pos && !returns ? 0 : result.snapped[i].offset,
          }))
        : [],
    [
      result,
      route,
      timeline,
      stops,
      startMinutes,
      returns,
      drift,
      playback.repair,
      review,
      visited,
      listState,
      frame?.delivered,
    ],
  );
  async function commit(next: Trip, view: RouteMode = mode) {
    if (!canEdit || busy) return;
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
  function updateTrip(issue: Issue) {
    if (!active || !frame) return;
    void operate(
      {
        action: 'incident',
        issue,
        batch: active.id,
        paused: !playback.stranded && playback.player.phase === 'paused',
        visit: visited,
        version: routeVersion(active),
        elapsed: playback.player.elapsed,
        rate: playback.player.rate,
      },
      issue.kind === 'repair'
        ? ''
        : issue.kind === 'ready'
          ? 'Repair saved. Trip resumed.'
          : issue.kind === 'condition'
            ? 'Vehicle condition updated.'
            : 'Remaining route recalculated.',
    );
  }
  async function operate(command: Command, success: string) {
    if (busy) return;
    working(true);
    try {
      await matching.send(command);
      if (command.action === 'publish') {
        remember(null);
        setData(command.trip);
        place(false);
      }
      if (
        command.action !== 'confirm' &&
        command.action !== 'beginRound' &&
        command.action !== 'incident' &&
        command.action !== 'priority'
      )
        playback.reset(partner ? 'optimized' : 'original');
      highlight(null);
      collapse(false);
      if (command.action !== 'confirm' && command.action !== 'beginRound') close();
      notify(success);
    } catch (err) {
      if (modal) fail(message(err));
      else notify(message(err));
    } finally {
      working(false);
    }
  }
  async function availability(command: import('./matching.ts').Availability, success = '') {
    if (busy) return;
    working(true);
    fail('');
    try {
      if (command.action === 'online') {
        await matching.save(command.rider);
        playback.reset('optimized');
        close();
        collapse(false);
        window.scrollTo(0, 0);
      } else await matching.availability(command);
      notify(success);
    } catch (error) {
      if (modal) fail(message(error));
      else notify(message(error));
    } finally {
      working(false);
    }
  }
  function publish(trip: Trip) {
    return operate(
      { action: 'publish', previous: pool?.id ?? null, trip },
      'Packages are now available to riders.',
    );
  }
  function importCSV() {
    open({
      kind: 'import',
      append: !!pool && hasActive(pool),
      poolId: pool?.id,
      count: pool?.trip.stops.length,
    });
  }
  function accept() {
    if (!pool || !offer || !profile || !route || !ticket) return;
    const { name, vehicle, price, speed, efficiency } = profile;
    return operate(
      {
        action: 'accept',
        offerId: ticket.offerId,
        pool: pool.id,
        ids: offer.ids,
        rider: { name, vehicle, price, speed, efficiency },
      },
      'Batch reserved. You can simulate the route or start deliveries.',
    );
  }
  function beginRound() {
    if (!review || busy || modal?.kind !== 'confirm' || modal.handover !== handover) return;
    fail('');
    if (active) return operate({ action: 'beginRound', batch: active.id, visit: visited }, '');
    playback.startPreviewRound();
  }
  async function record(outcome: Outcome | 'returned', reason?: string) {
    if (review || !handover || modal?.kind !== 'confirm' || modal.handover !== handover || busy)
      return;
    fail('');
    if (active)
      return operate(
        {
          action: 'confirm',
          batch: active.id,
          version: routeVersion(active),
          stop: nextId,
          visit: visited,
          outcome,
          reason,
          wait: waitingSeconds(playback.player),
        },
        '',
      );
    working(true);
    try {
      await playback.confirmPreview(outcome, reason);
    } catch (err) {
      fail(message(err));
    } finally {
      working(false);
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!modal) return;
    const f = new FormData(e.currentTarget),
      num = (k: string) => Number(f.get(k));
    try {
      if (modal.kind === 'release' && job)
        return operate(
          { action: 'release', batch: job.id },
          'Packages returned to the delivery pool.',
        );
      if (modal.kind === 'start' && job && base)
        return operate(
          { action: 'start', batch: job.id, first: num('first') || undefined },
          'Delivery run started.',
        );
      if (modal.kind === 'import') {
        const rows = await parseCSV(f.get('stops'), 51);
        const trip = { ...draft, stops: toStops(rows) };
        if (modal.append && modal.poolId && modal.count) {
          if (missingWeights(trip.stops)) throw Error('Include a weight for each incoming parcel.');
          return operate(
            { action: 'append', pool: modal.poolId, count: modal.count, trip },
            'New packages are available to other riders.',
          );
        }
        if ((modal.poolId ?? null) !== (pool?.id ?? null))
          throw Error('The pool changed. Reopen the import.');
        if (missingWeights(trip.stops)) {
          if (pool) throw Error('Include weight_kg for each package to replace the pool.');
          return commit(trip, 'original');
        }
        return publish(trip);
      }
      if (modal.kind === 'settings')
        return change({
          start: String(f.get('start') ?? ''),
          loop: f.has('loop'),
          speed: num('speed'),
          service: num('service'),
        });
      const depot = modal.kind === 'edit' && modal.index === 0;
      if (!depot && !validWeight(num('weight_kg')))
        throw Error('Enter a positive package weight in kg.');
      const entry = {
        name: String(f.get('name') ?? '').trim(),
        lat: num('lat'),
        lng: num('lng'),
        weight_kg: depot ? 0 : num('weight_kg'),
      };
      if (modal.kind === 'new') return change({ stops: [...stops, entry] });
      if (modal.kind === 'edit')
        return change({ stops: stops.map((s, i) => (i === modal.index ? entry : s)) });
    } catch (err) {
      fail(message(err));
    }
  }
  function exportFile(type: (typeof exportsList)[number][0]) {
    if (!route || !result) return;
    if (type === 'input')
      csv(
        'stops.csv',
        data.stops.map(({ name, lat, lng, weight_kg }) => ({ name, lat, lng, weight_kg })),
      );
    if (type === 'route')
      csv(
        'itinerary.csv',
        journey.map((s) => ({
          sequence: s.position,
          round: 1 + (timeline?.rounds.filter((r) => r.from < s.position).length ?? 0),
          package_number: s.packageNumber || '',
          outcome: timeline?.attempts[s.position - 1]?.outcome,
          reason: timeline?.attempts[s.position - 1]?.reason,
          wait_seconds: timeline?.attempts[s.position - 1]?.wait,
          name: s.name,
          weight_kg: s.weight_kg,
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
          properties: {
            name: s.name,
            weight_kg: s.weight_kg,
            sequence: s.position,
            round: 1 + (timeline?.rounds.filter((r) => r.from < s.position).length ?? 0),
            arrival: s.arrival,
          },
          geometry: {
            type: 'Point',
            coordinates:
              !s.index && s.position && !returns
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
        <Roles partner={partner} change={switchTo} disabled={busy} />
        <div className="navtools">
          {canEdit && previous && (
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
          {canEdit && (
            <button
              title="Reset or start new"
              aria-label="Reset or start new"
              onClick={() => open({ kind: 'reset' })}
            >
              <RotateCcw />
            </button>
          )}
          <button
            onClick={() => setDark(!dark)}
            aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            title={dark ? 'Light mode' : 'Dark mode'}
          >
            {dark ? <Sun /> : <Moon />}
          </button>
          {partner && (
            <button
              disabled={busy}
              className="outline"
              onClick={() => open({ kind: 'riders' })}
              title="Switch rider"
              aria-label="Switch rider"
            >
              <UserRound />
              <span>Switch rider</span>
            </button>
          )}
          {!partner && (
            <button className="outline" onClick={() => importCSV()} aria-label="Import CSV">
              <Upload />
              <span>Import CSV</span>
            </button>
          )}
          <button
            className="primary"
            onClick={() => open({ kind: 'export' })}
            aria-label="Export route"
            disabled={!route || (partner && !job && !offer)}
          >
            <Download />
            <span>Export route</span>
          </button>
        </div>
      </nav>
      {(notice || matching.offline) && !modal && (
        <div className="poolNotice" role="status">
          {matching.offline || notice}
        </div>
      )}
      {!matching.loaded ? (
        <section className="emptyState">
          <p>{matching.offline || 'Loading delivery pool…'}</p>
          {matching.offline && (
            <button className="primary" onClick={matching.refresh}>
              Retry
            </button>
          )}
        </section>
      ) : partner && !pool ? (
        <section className="emptyState">
          <Truck />
          <h1>Waiting for packages</h1>
          <p>
            The warehouse can import a CSV or use the sample packages. Suggestions will appear here
            when the pool opens.
          </p>
          <button className="primary" onClick={() => switchTo(false)}>
            Open warehouse <ArrowRight />
          </button>
        </section>
      ) : (
        <main className={mode + (partner ? ' partner' : ' manager')}>
          <aside>
            <header>
              <div>
                <h1>
                  {partner
                    ? job
                      ? 'My deliveries'
                      : offer
                        ? 'Suggested'
                        : held || matching.match?.standby
                          ? 'In review'
                          : 'Available'
                    : 'Packages'}{' '}
                  <em>{count}</em>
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
              ) : canEdit ? (
                <button className="outline" onClick={add} disabled={count >= 50}>
                  {adding ? <X /> : <Plus />}
                  {adding ? 'Cancel' : 'Add stop'}
                </button>
              ) : partner ? (
                <button
                  className="riderName"
                  onClick={() => open({ kind: 'riders' })}
                  title="Rider profiles"
                >
                  <UserRound />
                  {profile?.name ?? 'Rider'}
                </button>
              ) : (
                <span className="status">
                  {pool && hasActive(pool)
                    ? 'In progress'
                    : stats?.available
                      ? 'Pool open'
                      : 'Complete'}
                </span>
              )}
            </header>
            <button
              className="settings"
              disabled={!!scenario || (!!job && partner) || (!partner && !!pool)}
              onClick={() => open({ kind: partner ? 'vehicle' : 'settings' })}
              aria-label={partner ? 'Vehicle settings' : 'Trip settings'}
              title={partner ? 'Vehicle settings' : 'Trip settings'}
            >
              {partner ? (
                <>
                  <Truck />
                  <span>{data.vehicle?.name ?? profile?.vehicle.name ?? 'Select vehicle'}</span>
                  <i />
                  {job
                    ? active
                      ? currentConditions(active).traffic
                      : (timeline?.incidents.at(-1)?.traffic ?? data.vehicle?.traffic)
                    : profile
                      ? kg(profile.vehicle.availableKg!) + ' max'
                      : 'Capacity'}
                </>
              ) : (
                <>
                  <Clock3 /> {start} <i /> {loop ? <Repeat2 /> : <MoveRight />}{' '}
                  {loop ? 'Round trip' : 'One way'}
                </>
              )}{' '}
              {(canEdit || (partner && !job)) && <SlidersHorizontal />}
            </button>
            <div className="list" ref={listRef}>
              {journey
                .filter((s) => s.visible && (!statuses || !s.position || !!s.index))
                .map((s, pos) => (
                  <div
                    key={s.position}
                    data-state={s.index ? listState[s.index] : undefined}
                    className={
                      'stop ' +
                      (hover === s.index ? 'highlighted ' : '') +
                      (s.success
                        ? 'completed'
                        : frame?.leg && s.position === visited + 1
                          ? 'upcoming'
                          : '')
                    }
                    onMouseEnter={() => highlight(s.index)}
                    onMouseLeave={() => highlight(null)}
                  >
                    <button className="entry" onClick={() => edit(s.index)}>
                      <div className={'number ' + (!s.index ? 'warehouse' : '')}>
                        {!s.index ? <Warehouse /> : s.success ? <Check /> : s.packageNumber}
                      </div>
                      <div className="detail">
                        <strong>
                          {!s.index && pos ? (returns ? 'Return to hub' : 'End of route') : s.name}
                        </strong>
                        <small>
                          {priorities?.includes(stops[s.index]) &&
                          s.position > visited &&
                          (s.state === 'Pending' || s.state === 'Reattempt') ? (
                            <b className="urgent">Urgent · </b>
                          ) : null}
                          {!!s.index &&
                            ['Reattempt', 'Return pending', 'Returned'].includes(s.state) && (
                              <b>{s.state} · </b>
                            )}
                          {pos ? (
                            !s.index ? (
                              'Finish'
                            ) : s.weight_kg ? (
                              kg(s.weight_kg)
                            ) : (
                              <b className="urgent">Add weight</b>
                            )
                          ) : (
                            'Starting point'
                          )}
                          {!statuses &&
                            pos > 0 &&
                            s.arrival !== 'On hold' &&
                            (s.state === 'Pending' || s.success) &&
                            ' · ' + dist(s.distance)}
                        </small>
                      </div>
                      {statuses && s.index !== 0 ? (
                        <span className={'pkgStatus s' + statuses[s.index].replace(' ', '')}>
                          {statuses[s.index]}
                        </span>
                      ) : (
                        <time>{s.deferred ? 'Next round' : s.arrival}</time>
                      )}
                      <ChevronRight />
                    </button>
                    {canEdit && !optimized && s.index !== 0 && (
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
              {(!saved || !stored) && (
                <p className="error">Browser storage unavailable. Export to save.</p>
              )}
              {error && (
                <p className="error">
                  {error}
                  <button onClick={retry}>Retry</button>
                </p>
              )}
              {loading && <p role="status">Computing paths…</p>}
            </div>
            <div className="bottom">
              {!partner ? (
                <>
                  <button
                    className="primary"
                    onClick={() => csv('routex-sample.csv', defaults.stops)}
                  >
                    <Download />
                    Download sample CSV
                  </button>
                  <p>One depot · Up to 50 packages</p>
                </>
              ) : scenario ? (
                <>
                  <button className="primary" onClick={() => open({ kind: 'history' })}>
                    <Clock3 />
                    Event history ({scenario.changes.length}) <ArrowRight />
                  </button>
                  <p>Simulation only · Saved plan unchanged</p>
                </>
              ) : active ? (
                <>
                  <button className="primary" onClick={() => switchTo(false)}>
                    <Warehouse />
                    Warehouse manager
                    <ArrowRight />
                  </button>
                  <p>
                    {complete(active)
                      ? 'Batch complete'
                      : 'Only confirmed drops count as delivered'}
                  </p>
                </>
              ) : canDrive ? (
                <>
                  <button
                    className={
                      'primary' +
                      (playback.player.phase === 'ready' && !compact ? ' startInList' : '')
                    }
                    disabled={!route}
                    onClick={() => open({ kind: 'start' })}
                  >
                    <ClipboardCheck />
                    Start deliveries
                    <ArrowRight />
                  </button>
                  <div className="batchLinks">
                    <button
                      className="compareLink"
                      disabled={!route}
                      onClick={() => open({ kind: 'compare' })}
                    >
                      Compare algorithms <ArrowUpRight />
                    </button>
                    <button
                      className="compareLink"
                      disabled={busy}
                      onClick={() => open({ kind: 'release' })}
                    >
                      Release batch
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <button className="primary" onClick={() => open({ kind: 'vehicle' })}>
                    <Truck />
                    {profile ? 'Change vehicle' : 'Vehicle settings'} <ArrowRight />
                  </button>
                  <p>
                    {held
                      ? 'Waiting for a one-trip decision'
                      : matching.inactive
                        ? 'Offers paused'
                        : matching.match?.standby && !offer
                          ? 'Waiting for a match'
                          : remaining.length + ' available to you'}
                    {offer ? ' · ' + offer.ids.length + ' suggested' : ''}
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
                  statuses={statuses}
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
                  disruptions={active?.disruptions ?? scenario?.disruptions}
                  priority={priorities}
                  eligible={eligible}
                  adding={adding || !!picking}
                />
                {picking ? (
                  <button
                    className="pickHint"
                    onClick={() => open({ kind: active ? 'issue' : 'inject', selected: picking })}
                  >
                    <MapPin />
                    {problem || 'Choose a highlighted road'} <X />
                  </button>
                ) : (
                  <>
                    {canDrive && !active ? (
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
                    ) : (
                      <div className="mapCaption">
                        <MapPin />
                        {!partner
                          ? pool
                            ? 'Package locations'
                            : 'Warehouse route'
                          : active
                            ? 'Optimized route'
                            : offer
                              ? 'Batch preview'
                              : held
                                ? 'One-trip offers'
                                : matching.match?.standby
                                  ? 'Waiting for a match'
                                  : 'Available stops'}
                        <span>·</span>
                        {start}
                      </div>
                    )}
                    {adding ? (
                      <button className="hint" onClick={() => place(false)}>
                        <MapPin />
                        Select a point on the map <X />
                      </button>
                    ) : (
                      canEdit && (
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
                    {statuses && !partner && (
                      <div className="legend stateKey">
                        {[
                          'Available',
                          'Reserved',
                          'On route',
                          'Delivered',
                          'Reattempt',
                          'Return pending',
                          'Returned',
                        ]
                          .filter((state) => statuses.includes(state))
                          .map((s) => (
                            <span key={s}>
                              <i data-state={s} />
                              {s}
                            </span>
                          ))}
                      </div>
                    )}
                    {!statuses && !adding && route && !!count && (
                      <div className="legend">
                        <i />
                        {scenario || active?.disruptions?.length
                          ? 'Replanned'
                          : optimized
                            ? 'Optimized'
                            : 'Input order'}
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
              {!adding && !picking && !partner && (
                <WarehousePanel
                  pool={pool}
                  readyRiders={matching.ready}
                  pending={
                    matching.dispatch?.riders.filter((r) => r.status === 'Offered').length ?? 0
                  }
                  dispatch={() => open({ kind: 'dispatch' })}
                  upload={() => importCSV()}
                  publish={() => publish(draft)}
                  details={() => open({ kind: 'activity' })}
                  ready={!!route && !!count && !missing && !busy}
                  missing={missing}
                  open={() => switchTo(true)}
                />
              )}
              {partner && !job && (
                <PartnerPanel
                  profile={profile}
                  offer={offer}
                  deadline={matching.deadline}
                  inactive={matching.inactive}
                  missLimit={matching.dispatch?.missLimit ?? 2}
                  choose={() => open({ kind: 'vehicle' })}
                  plan={
                    profile &&
                    matching.match &&
                    ticket &&
                    !matching.match.single &&
                    remaining.length &&
                    (!offer || remaining.length > offer.ids.length)
                      ? () => open({ kind: 'trips', offerId: ticket.offerId })
                      : undefined
                  }
                  accept={accept}
                  disabled={!route || busy || !!matching.offline}
                  reject={() =>
                    pool &&
                    offer &&
                    ticket &&
                    availability(
                      { action: 'decline', pool: pool.id, ids: offer.ids, offerId: ticket.offerId },
                      'Batch declined. We’ll check for other matches.',
                    )
                  }
                  available={remaining.length}
                  match={matching.match}
                  toggle={() =>
                    profile &&
                    availability(
                      matching.match ? { action: 'offline' } : { action: 'online', rider: profile },
                    )
                  }
                  retry={() => availability({ action: 'review' })}
                />
              )}
              {active && frame && !picking && (
                <DeliveryPanel
                  job={active}
                  issue={() => open({ kind: playback.repair ? 'repair' : 'issue' })}
                  frame={frame}
                  report={showReport}
                  priority={() => open({ kind: 'priority' })}
                  confirm={askForConfirmation}
                  playback={playback}
                  startMinutes={startMinutes}
                  deadline={matching.deadline}
                  moreTrips={!!active.planned && !!ticket && remaining.length > 0}
                  another={reviewNext}
                />
              )}
              {!adding && !picking && result && canDrive && !active && (
                <SimulationPanel
                  playback={playback}
                  report={showReport}
                  confirm={askForConfirmation}
                  startDeliveries={() => open({ kind: 'start' })}
                  inject={() => open({ kind: 'inject' })}
                  history={() => open({ kind: 'history' })}
                  startMinutes={startMinutes}
                  compact={compact}
                  collapse={() => collapse(!compact)}
                />
              )}
            </div>
            <div className="metrics">
              {statuses && stats ? (
                <>
                  <div>
                    <span>
                      <Package />
                      {held ? 'In pool' : 'Available'}
                    </span>
                    <b>{stats.available}</b>
                  </div>
                  <div>
                    <span>
                      <Truck />
                      With riders
                    </span>
                    <b>{stats.claimed}</b>
                  </div>
                  <div>
                    <span>
                      <Weight />
                      Open load
                    </span>
                    <b>{kg(stats.weight)}</b>
                  </div>
                  <div>
                    <span>
                      <Check />
                      Delivered
                    </span>
                    <b>
                      {stats.delivered} / {stats.total}
                    </b>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <span>
                      <Route />
                      Total distance
                    </span>
                    <b>{route && !active?.inaccessible?.length ? km(route.meters) : '—'}</b>
                  </div>
                  <div>
                    <span>
                      <Clock3 />
                      {done ? 'Trip duration' : 'Est. duration'}
                    </span>
                    <b>
                      {route && !active?.inaccessible?.length ? Math.round(elapsed) + ' min' : '—'}
                    </b>
                  </div>
                  {canDrive ? (
                    <div>
                      <span>
                        <Fuel />
                        Est. fuel cost
                      </span>
                      <b>
                        {timeline && !active?.inaccessible?.length ? money(timeline.cost) : '—'}
                      </b>
                    </div>
                  ) : (
                    <div>
                      <span>
                        <Weight />
                        Total load
                      </span>
                      <b>{!partner && missing ? '—' : kg(load)}</b>
                    </div>
                  )}
                  {!canDrive ? (
                    <div>
                      <span>
                        <Package />
                        Packages
                      </span>
                      <b>{count}</b>
                    </div>
                  ) : (
                    <button
                      title={
                        scenario
                          ? 'Event history'
                          : hasIncidents
                            ? 'Incident history'
                            : changes
                              ? 'Priority history'
                              : 'Compare algorithms'
                      }
                      className={changes && impact > 0.5 ? 'delayed' : undefined}
                      onClick={() =>
                        open({
                          kind: scenario
                            ? 'history'
                            : hasIncidents
                              ? 'incidents'
                              : changes
                                ? 'priority'
                                : 'compare',
                        })
                      }
                      disabled={!route}
                    >
                      <span>
                        {changes ? <Clock3 /> : <TrendingDown />}
                        {changes
                          ? hasIncidents
                            ? 'Incident impact'
                            : 'Trip time change'
                          : optimized
                            ? timeline?.attempts.length
                              ? 'Initial saving'
                              : 'Distance saved'
                            : 'Possible saving'}
                      </span>
                      <b>
                        {active?.inaccessible?.length
                          ? 'On hold'
                          : changes
                            ? timeDelta(impact)
                            : savedPct.toFixed(1) + '%'}{' '}
                        <ArrowUpRight />
                      </b>
                    </button>
                  )}
                </>
              )}
            </div>
          </section>
        </main>
      )}
      {modal && (
        <Dialog
          title={
            modal.kind === 'confirm'
              ? review
                ? 'Reattempt route optimized'
                : !active
                  ? 'Simulated handover'
                  : nextId
                    ? 'Confirm delivery'
                    : 'Confirm depot return'
              : modal.kind === 'import' && modal.append
                ? 'New warehouse arrivals'
                : headings[modal.kind]
          }
          close={() => {
            if (!busy) close();
          }}
        >
          {modal.kind === 'dispatch' && matching.dispatch && (
            <DispatchBoard
              batches={pool?.batches ?? []}
              data={matching.dispatch}
              offset={matching.offset}
            />
          )}
          {modal.kind === 'trips' &&
            (modal.offerId !== ticket?.offerId || !matching.match || !remaining.length || job) && (
              <>
                <p>
                  {matching.match?.held.length
                    ? 'A rider can take this batch in one trip. Split trips reopen if all eligible riders decline, time out or become unavailable.'
                    : 'This offer expired or changed. Review your latest match.'}
                </p>
                <button className="primary planAction" onClick={close}>
                  Back to matching
                </button>
              </>
            )}
          {modal.kind === 'trips' &&
            pool &&
            profile &&
            !job &&
            matching.match &&
            ticket &&
            modal.offerId === ticket.offerId &&
            remaining.length > 0 && (
              <TripPlanner
                deadline={matching.deadline}
                firstTrip={1 + matching.owned.filter((b) => b.planned && complete(b)).length}
                geo={geo}
                pool={pool}
                rider={profile}
                remaining={remaining}
                busy={busy}
                changeVehicle={() => open({ kind: 'vehicle' })}
                accept={(plan) => {
                  const { name, vehicle, speed, efficiency, price } = profile;
                  operate(
                    {
                      action: 'accept',
                      offerId: ticket.offerId,
                      pool: pool.id,
                      rider: { name, vehicle, speed, efficiency, price },
                      ids: plan.trips[0].ids,
                      planned: true,
                      basis: plan.basis,
                    },
                    'Trip reserved. Only these packages are assigned to you.',
                  );
                }}
              />
            )}
          {modal.kind === 'priority' && active && frame && (
            <PriorityForm
              job={active}
              playback={playback}
              start={startMinutes}
              busy={busy}
              apply={(stop) =>
                operate(
                  {
                    action: 'priority',
                    batch: active.id,
                    stop,
                    visit: visited,
                    version: routeVersion(active),
                    elapsed: playback.player.elapsed,
                    waiting: waitingSeconds(playback.player),
                  },
                  stops[stop].name + ' moved to the next stop.',
                )
              }
            />
          )}
          {modal.kind === 'activity' && pool && <Activity pool={pool} />}
          {modal.kind === 'release' && job && (
            <form onSubmit={submit}>
              <p>Return all {job.ids.length} packages to the pool for other riders to accept.</p>
              <div className="foot">
                <button className="primary" disabled={busy}>
                  Release packages
                </button>
              </div>
            </form>
          )}
          {modal.kind === 'riders' && (
            <>
              <p>
                Switching profiles keeps checked-in riders available. Choose Go offline on a rider’s
                matching panel to stop receiving offers.
              </p>
              {matching.profiles.map((p) => (
                <button
                  className="block"
                  key={p.key}
                  onClick={() => {
                    matching.choose(p.key);
                    close();
                    playback.reset('optimized');
                    notify('');
                  }}
                >
                  <span>
                    {p.name} · {p.vehicle.name}
                  </span>
                  {p.key === profile?.key ? <Check /> : <ArrowRight />}
                </button>
              ))}
              <button
                className="primary"
                onClick={() => {
                  matching.choose(crypto.randomUUID());
                  playback.reset('optimized');
                  open({ kind: 'vehicle' });
                  notify('');
                }}
              >
                <Plus />
                New rider
              </button>
            </>
          )}
          {modal.kind === 'vehicle' && !job && (
            <VehicleForm
              trip={pool?.trip ?? draft}
              rider={profile}
              save={(rider) => availability({ action: 'online', rider })}
            />
          )}
          {modal.kind === 'start' && job && (
            <form onSubmit={submit}>
              <p>
                {job.partner} · {data.vehicle?.name} · {kg(load)}
              </p>
              <p>
                The trip clock keeps running at each stop. Record the outcome to continue. RouteX
                optimizes reattempts after every round. Return undelivered packages to the
                warehouse.
              </p>
              {base && count > 1 && (
                <label className="beforeDeparture">
                  Customer priority
                  <select name="first">
                    <option value="">No request · use optimized order</option>
                    {base.optimized.order.filter(Boolean).map((id) => (
                      <option value={id} key={id}>
                        {data.stops[id].name} · {kg(data.stops[id].weight_kg!)} · #{id}
                      </option>
                    ))}
                  </select>
                  <small>Optional. Choose an existing package to deliver first.</small>
                </label>
              )}
              <div className="foot">
                <button className="primary" disabled={busy}>
                  Start optimized route
                  <ArrowRight />
                </button>
              </div>
            </form>
          )}
          {modal.kind === 'confirm' &&
            modal.handover === handover &&
            frame &&
            timeline &&
            (review ? (
              <RoundReview
                frame={frame}
                timeline={timeline}
                round={review}
                busy={busy}
                start={beginRound}
                preview={!active}
              />
            ) : (
              <HandOver
                key={handover}
                timeline={timeline}
                frame={frame}
                start={startMinutes}
                busy={busy}
                preview={!active}
                save={record}
              />
            ))}
          {modal.kind === 'attempts' && timeline && (
            <AttemptHistory
              attempts={timeline.attempts}
              order={timeline.packages}
              stops={stops}
              returned={done}
            />
          )}
          {modal.kind === 'report' && timeline && (
            <>
              {active && ticket && (
                <NextOffer
                  deadline={matching.deadline}
                  review={reviewNext}
                  planned={!!active.planned}
                />
              )}
              <TripReport timeline={timeline} preview={!active} />
              {active && hasIncidents && playback.plans && (
                <IncidentReport job={active} planned={playback.plans.optimized} actual={timeline} />
              )}
              {active && <RiderSummary batches={matching.owned} />}
            </>
          )}
          {modal.kind === 'details' && stops[modal.index] && (
            <>
              <h3>{stops[modal.index].name}</h3>
              <p>
                {modal.index ? kg(stops[modal.index].weight_kg!) + ' package' : 'Starting depot'}
              </p>
              {assignedBatch && (
                <AttemptHistory
                  attempts={history(assignedBatch)}
                  order={assignedBatch.order}
                  stops={assignedBatch.trip.stops}
                  only={assignedBatch.ids.indexOf(detailIndex) + 1}
                  returned={assignedBatch.returned}
                />
              )}
              {!!modal.index && partner && job && timeline && (
                <AttemptHistory
                  attempts={timeline.attempts}
                  order={timeline.packages}
                  stops={stops}
                  only={modal.index}
                  returned={done}
                />
              )}
              <p>
                {stops[modal.index].lat}, {stops[modal.index].lng}
              </p>
              <p>
                {partner && job
                  ? 'Reserved by ' + job.partner
                  : pool && modal.index && !partner
                    ? packageStatus(pool, modal.index)
                    : 'Delivery pool'}{' '}
                · Departure {start}
              </p>
            </>
          )}
          <Suspense fallback={<p>Loading trip details…</p>}>
            {modal.kind === 'issue' && active && snapshot && (
              <IssueForm
                job={active}
                snapshot={snapshot}
                selected={modal.selected}
                pick={pickOnMap}
                resetError={() => fail('')}
                apply={updateTrip}
                busy={busy}
              />
            )}
            {modal.kind === 'repair' && active && frame && playback.repair && (
              <RepairDialog
                job={active}
                frame={frame}
                downtime={playback.downtime}
                apply={updateTrip}
                busy={busy}
              />
            )}
            {modal.kind === 'incidents' && active && (
              <>
                <p>Changes are measured against the preceding plan.</p>
                <IncidentHistory job={active} />
              </>
            )}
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
          </Suspense>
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
                        ['service', 'Est. minutes per drop', service, 0, 180],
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
                    Minutes per drop are used for planning and Auto Compare. Interactive trips
                    measure the time spent at each stop.
                  </p>
                </>
              ) : modal.kind === 'import' ? (
                <>
                  <p>
                    {modal.append
                      ? 'Upload only the new packages with the same depot in row one. These packages will be offered to other riders in a separate batch. Accepted batches stay unchanged.'
                      : 'Use 0 kg for the first row (depot) and a positive weight for each of up to 50 deliveries. Import opens the pool automatically.'}
                  </p>
                  {modal.append && (
                    <small>{51 - modal.count!} package slots left in this pool</small>
                  )}
                  {pool && !modal.append && (
                    <p className="error">
                      {hasActive(pool)
                        ? 'Finish or release active batches before importing a new pool.'
                        : 'Importing replaces the current pool, including its unclaimed packages and delivery history.'}
                    </p>
                  )}
                  <a href="/stops.csv" download>
                    Download sample CSV
                  </a>
                  <label>
                    CSV with name, lat, lng, weight_kg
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
                  {!(modal.kind === 'edit' && modal.index === 0) && (
                    <label>
                      Package weight (kg)
                      <input
                        required
                        name="weight_kg"
                        type="number"
                        min="0.001"
                        step="0.001"
                        defaultValue={modal.point.weight_kg}
                      />
                    </label>
                  )}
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
                <button
                  className="primary"
                  disabled={
                    busy ||
                    (modal.kind === 'import' &&
                      !!pool &&
                      (modal.append ? modal.count === 51 : hasActive(pool)))
                  }
                >
                  <Check />
                  {modal.kind === 'import'
                    ? modal.append
                      ? 'Add to pool'
                      : pool
                        ? 'Replace pool'
                        : 'Import packages'
                    : modal.kind === 'new'
                      ? 'Add delivery'
                      : 'Save changes'}
                </button>
              </div>
            </form>
          )}
          {modal.kind === 'compare' && base && (
            <>
              <p>
                Planned routes use the same depot and stops. Live reattempts and detours are
                excluded.
              </p>
              {comparison(base).map(([key, val]) => (
                <div className="measure" key={key}>
                  <div>
                    {key}
                    <b>{km(val)}</b>
                  </div>
                  <progress
                    value={val}
                    max={Math.max(1, base.nearestMeters, base.original.meters)}
                  />
                </div>
              ))}
              <h3>
                {km(delta)} shorter · {money(Math.abs(costDifference))}{' '}
                {costDifference >= 0 ? 'estimated fuel savings' : 'extra estimated fuel cost'}
              </h3>
              <p>
                {base.exact
                  ? 'Up to 12 deliveries, dynamic programming finds the shortest order on this graph.'
                  : 'Above 12 deliveries, 2-opt improves both the original and nearest-neighbour orders. The shorter result may still be suboptimal.'}{' '}
                Stops snap to connected road vertices. Routes are for planning only.
              </p>
              {!active && (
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
              )}
            </>
          )}
          {modal.kind === 'export' &&
            exportsList
              .filter(([key]) => !statuses || key === 'input')
              .map(([type, label]) => (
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
              <button className="block" onClick={() => commit(defaults, 'original')}>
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
