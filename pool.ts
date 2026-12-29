import type { DispatchPool } from './fleet.ts';
import { offerDesk, type OfferOptions } from './offers.ts';
import { planTrips } from './planner.ts';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { isRecord, type RouteResult } from './shared.ts';
import { requireInput as check } from './runtime.ts';
import {
  assign,
  drivingSpeed,
  complete,
  confirmStop,
  history,
  needsDepot,
  type Assignment,
  startDelivery,
  validWeight,
  vehicleError,
} from './src/manifest.ts';
import { batchTrip, hasActive, signature, type PoolView, type Rider } from './src/matching.ts';
import { recordIncident, retryPlan } from './incidents.ts';
import { repairOf, routeVersion, currentTrip } from './src/incidents.ts';
import { deliveryTimeline, prioritize } from './src/priority.ts';
import { roadPoints, snap } from './network.ts';
import { roundComplete, pendingRound, startRound } from './src/rounds.ts';
import { appendVisit, maxAttempts, reasons } from './src/attempts.ts';
import type { Trip } from './src/utils.ts';

type State = DispatchPool;
function conflict(ok: unknown, message: string): asserts ok {
  if (!ok) throw Object.assign(Error(message), { status: 409 });
}
function range(x: unknown, min: number, max: number) {
  return typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max;
}
function parseTrip(raw: unknown): Trip {
  check(
    isRecord(raw) &&
      typeof raw.loop === 'boolean' &&
      Array.isArray(raw.stops) &&
      raw.stops.length >= 2 &&
      raw.stops.length <= 51 &&
      raw.stops.every(isRecord),
    'Upload a depot and 1–50 deliveries.',
  );
  check(
    raw.stops[0].weight_kg === 0 && raw.stops.slice(1).every((s) => validWeight(s.weight_kg)),
    'Check the depot and package weights.',
  );
  check(
    typeof raw.start === 'string' &&
      /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(raw.start) &&
      range(raw.speed, 1, 150) &&
      range(raw.service, 0, 180) &&
      Number.isInteger(raw.service),
    'Check the departure settings.',
  );
  const { start, loop, speed, service, stops } = raw as unknown as Trip;
  return {
    start,
    loop,
    speed,
    service,
    price: 102,
    efficiency: 14,
    stops: stops.map(({ name, lat, lng, weight_kg }) => ({ name, lat, lng, weight_kg })),
  };
}
function parseRider(r: unknown): Rider {
  check(
    isRecord(r) &&
      typeof r.name === 'string' &&
      r.name.trim().length > 0 &&
      r.name.length <= 40 &&
      isRecord(r.vehicle),
    'Enter your name and vehicle.',
  );
  const v = r.vehicle;
  check(
    typeof v.name === 'string' &&
      v.name.trim() &&
      v.name.length <= 35 &&
      validWeight(v.availableKg) &&
      typeof v.condition === 'string' &&
      typeof v.traffic === 'string' &&
      range(r.speed, 1, 150) &&
      range(r.price, 0, 1000) &&
      range(r.efficiency, 0.01, Number.MAX_VALUE),
    'Check capacity and vehicle details.',
  );
  const { name, vehicle, efficiency, speed, price } = r as unknown as Rider;
  const { capacity, threshold, loss, traffic, condition, availableKg } = vehicle;
  return {
    name: name.trim(),
    efficiency,
    speed,
    price,
    vehicle: { name: vehicle.name, capacity, threshold, loss, traffic, condition, availableKg },
  };
}

async function recordVisit(
  b: Assignment,
  input: Record<string, unknown>,
  compute: (input: unknown) => Promise<RouteResult>,
) {
  const rounds = b.rounds ?? [];
  conflict(!pendingRound(rounds), 'Start the reattempt round before recording another visit.');
  const visits = history(b);
  const id = b.order?.[visits.length] ?? 0;
  // Accept older success-only clients until the first retry or failure.
  const legacy =
    input.outcome === undefined &&
    input.visit === undefined &&
    visits.length === b.confirmed.length;
  conflict(
    b.order && !complete(b) && input.stop === id && (legacy || input.visit === visits.length),
    'Only the current visit can be confirmed. Refresh your trip.',
  );
  const outcome = legacy ? (id ? 'delivered' : 'returned') : input.outcome;
  const wait = legacy ? 0 : input.wait;
  check(
    typeof wait === 'number' && range(wait, 0, Number.MAX_SAFE_INTEGER / 1000),
    'Invalid waiting time.',
  );
  if (!id) {
    check(outcome === 'returned' && needsDepot(b), 'Confirm the warehouse return.');
    return { ...b, returned: true, returnWait: wait };
  }
  check(
    outcome === 'delivered' || outcome === 'retry' || outcome === 'failed',
    'Choose a delivery outcome.',
  );
  const reason =
    outcome === 'failed' && typeof input.reason === 'string' ? input.reason.trim() : undefined;
  check(
    outcome !== 'failed' || (reason && reasons.some((r) => r === reason)),
    'Choose a reason for this failed delivery.',
  );
  conflict(
    outcome !== 'retry' || visits.filter((a) => a.stop === id).length < maxAttempts - 1,
    'This is the final attempt.',
  );
  const next = confirmStop(b, id, {
    stop: id,
    outcome,
    wait,
    at: new Date().toISOString(),
    reason,
  });
  const loop = needsDepot(next);
  const order = next.order!;
  const trip = { ...currentTrip(b), loop };
  if (roundComplete(order, next.attempts!, rounds)) {
    return retryPlan(next, compute);
  } else if (outcome === 'retry' || (loop && !needsDepot(b))) {
    if (b.blockedFrom !== undefined) {
      // The forecast ends at the first disconnected stop. A future retry
      // or newly required depot return stays pending beyond that boundary.
      const end = b.tail?.at(-1)?.path.at(-1) ?? b.firstLegs!.at(-1)!.path.at(-1)!;
      next.tail = [...(b.tail ?? []), { meters: 0, path: [end], costs: [] }];
      return next;
    }
    const legs = await appendVisit(
      trip,
      b.order.at(-1)!,
      outcome === 'retry' ? id : undefined,
      compute,
      snap(b.trip.stops[b.order.at(-1)!]).node,
      b.disruptions,
    );
    const tail = b.tail ?? [];
    next.tail = [...tail.slice(0, needsDepot(b) ? -1 : undefined), ...legs];
  }
  return next;
}

// The full pool has at most 50 packages. Keeping one small snapshot per revision
// makes availability checks and all-or-nothing reservations a single transaction.
export function poolApi(
  app: Express,
  file: string,
  compute: (input: unknown) => Promise<RouteResult>,
  options: OfferOptions = {},
) {
  const db = new DatabaseSync(file);
  db.exec(
    'PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS delivery_pool (id INTEGER PRIMARY KEY CHECK (id=1), state TEXT NOT NULL)',
  );
  const query = db.prepare('SELECT state FROM delivery_pool WHERE id=1');
  const put = db.prepare('INSERT OR REPLACE INTO delivery_pool(id,state) VALUES (1,?)');
  function read(): State | undefined {
    const row = query.get();
    return row ? JSON.parse(String(row.state)) : undefined;
  }
  const desk = offerDesk(db, read, options);
  const { fleet, now } = desk;
  function view(s: State | undefined, key?: string): PoolView {
    if (!s) return { pool: null };
    return {
      ...desk.info(s, key),
      pool: s.pool,
      excluded: key ? s.excluded?.[key] : undefined,
      owned: s.pool.batches.filter((b) => s.owners[b.id] === key).map((b) => b.id),
      mine: s.pool.batches.findLast((b) => s.owners[b.id] === key)?.id,
    };
  }
  app.get('/api/pool', (req, res) => {
    res.set('Cache-Control', 'no-store').json(view(read(), req.get('X-RouteX-Rider')));
  });
  app.post('/api/availability', (req, res) => {
    const key = req.get('X-RouteX-Rider');
    const input: unknown = req.body;
    check(key && /^[0-9a-f-]{36}$/i.test(key) && isRecord(input), 'Choose a rider session.');
    desk.snapshot();
    if (input.action === 'pulse') {
      res.json({ online: fleet.pulse(key) });
      return;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const s = read();
      conflict(s, 'The warehouse has not uploaded packages yet.');
      const entries = desk.reconcile(s).entries;
      const entry = entries.find((v) => v.id === key);
      if (input.action === 'offline') fleet.offline(key);
      else if (input.action === 'online') {
        const rider = parseRider(input.rider);
        const trip = batchTrip(s.pool, [], rider);
        const error = vehicleError(trip);
        check(!error, error);
        conflict(
          !s.pool.batches.some((b) => s.owners[b.id] === key && !complete(b)),
          'Finish or release your current batch first.',
        );
        const current = entry && !entry.inactive ? entry : undefined;
        fleet.save({
          id: key,
          name: rider.vehicle.name,
          capacity: rider.vehicle.availableKg!,
          rider: rider.name,
          speed: drivingSpeed(trip),
          since: current?.since ?? now(),
          declined: current?.declined ?? [],
          misses: current?.misses ?? 0,
        });
      } else {
        conflict(entry && !entry.inactive, 'Go online to see the latest offers.');
        if (input.action === 'review') {
          entry.declined = [];
          fleet.save(entry);
        } else if (input.action === 'decline') {
          const { rider, offer, ticket } = desk.validate(s, key, input.offerId);
          conflict(
            input.pool === s.pool.id &&
              Array.isArray(input.ids) &&
              input.ids.every(Number.isInteger) &&
              signature(offer.ids) === signature(input.ids),
            'This batch changed. Review your new suggestion.',
          );
          desk.respond(rider, s, ticket, offer.ids, 'rejected');
        } else check(false, 'Unknown availability action.');
      }
      desk.commit(desk.reconcile(s));
      res.json(view(s, key));
    } catch (error) {
      if (db.isTransaction !== false) db.exec('ROLLBACK');
      throw error;
    }
  });
  function sameVehicle(entry: { name: string; capacity: number; rider?: string }, rider: Rider) {
    conflict(
      entry.capacity === rider.vehicle.availableKg &&
        entry.name === rider.vehicle.name &&
        (!entry.rider || entry.rider === rider.name),
      'Your vehicle settings changed. Review the latest offer.',
    );
  }
  // A preview never reserves parcels. Acceptance repeats the calculation and
  // verifies the same available package IDs inside the write transaction.
  async function preview(input: Record<string, unknown>, key: string, compare: boolean) {
    const s = read();
    conflict(s && s.pool.id === input.pool, 'This pool changed. Review the latest packages.');
    conflict(
      !s.pool.batches.some((b) => s.owners[b.id] === key && !complete(b)),
      'Finish or release your current batch first.',
    );
    const rider = parseRider(input.rider);
    const error = vehicleError(batchTrip(s.pool, [], rider));
    check(!error, error);
    const { matches, entries } = desk.snapshot();
    const status = matches.get(key),
      entry = entries.find((v) => v.id === key);
    conflict(
      entry &&
        status?.ticket &&
        status.ticket.offerId === input.offerId &&
        now() < status.ticket.expiresAt,
      'The offer changed. Return to matching.',
    );
    sameVehicle(entry, rider);
    const ids = status.ids;
    conflict(
      input.basis === signature(ids),
      'Available packages changed. Review the refreshed trips.',
    );
    return planTrips(s.pool, rider, ids, compare);
  }
  app.post('/api/trips', async (req, res) => {
    const key = req.get('X-RouteX-Rider');
    check(key && /^[0-9a-f-]{36}$/i.test(key) && isRecord(req.body), 'Choose a rider session.');
    res.json(await preview(req.body, key, true));
  });
  app.post('/api/pool', async (req, res) => {
    const input: unknown = req.body;
    check(isRecord(input), 'Expected a pool operation.');
    const key = req.get('X-RouteX-Rider');
    check(key && /^[0-9a-f-]{36}$/i.test(key), 'Choose a rider session.');
    // Never hold a database lock across a call to the road solver.
    let upload: Trip | undefined, order: number[] | undefined;
    let visit: Assignment | undefined;
    let departure: Assignment | undefined;
    let incoming: Trip | undefined;
    let first: import('./src/matching.ts').TripEstimate | undefined;
    if (input.action === 'accept' && input.planned === true) {
      first = (await preview(input, key, false)).trips[0];
      conflict(first, 'No parcels fit this vehicle.');
    } else if (input.action === 'append') {
      incoming = parseTrip(input.trip);
      await compute(incoming);
    } else if (input.action === 'publish') {
      upload = parseTrip(input.trip);
      await compute(upload);
    } else if (input.action === 'start') {
      const s = read();
      const b = s?.pool.batches.find((b) => b.id === input.batch && s.owners[b.id] === key);
      conflict(b && !b.order, 'This batch is no longer ready to start.');
      const original = (await compute(b.trip)).optimized;
      order = original.order;
      if (input.first !== undefined) {
        check(
          typeof input.first === 'number' && order.includes(input.first) && input.first !== 0,
          'Select a package in this batch.',
        );
        departure = await prioritize(
          startDelivery(b, order),
          input.first,
          0,
          roadPoints,
          compute,
          true,
        );
        const { distance, seconds, cost } = deliveryTimeline(departure, original, roadPoints);
        departure.departurePlan = { distance, seconds, cost };
      }
    } else if (input.action === 'incident') {
      const s = read();
      const b = s?.pool.batches.find((b) => b.id === input.batch && s.owners[b.id] === key);
      conflict(
        b?.order &&
          !complete(b) &&
          !pendingRound(b.rounds ?? []) &&
          input.visit === history(b).length &&
          input.version === routeVersion(b),
        'This trip changed. Review your route.',
      );
      visit = await recordIncident(b, input, compute, now());
    } else if (input.action === 'priority') {
      const s = read();
      const b = s?.pool.batches.find((b) => b.id === input.batch && s.owners[b.id] === key);
      conflict(
        b?.order &&
          !repairOf(b) &&
          b.blockedFrom === undefined &&
          !complete(b) &&
          !pendingRound(b.rounds ?? []) &&
          input.visit === history(b).length &&
          input.version === routeVersion(b),
        'This trip changed. Review your route.',
      );
      check(
        typeof input.stop === 'number' &&
          Number.isInteger(input.stop) &&
          typeof input.elapsed === 'number' &&
          Number.isFinite(input.elapsed),
        'Select a pending package.',
      );
      const waiting = input.waiting ?? 0;
      check(
        typeof waiting === 'number' && range(waiting, 0, Number.MAX_SAFE_INTEGER / 1000),
        'Invalid waiting time.',
      );
      visit = await prioritize(b, input.stop, input.elapsed, roadPoints, compute, false, waiting);
    } else if (input.action === 'confirm') {
      const s = read();
      const b = s?.pool.batches.find((b) => b.id === input.batch && s.owners[b.id] === key);
      conflict(b, 'This batch belongs to another rider.');
      conflict(
        !repairOf(b) && b.blockedFrom !== history(b).length,
        'Resolve the incident before confirming a stop.',
      );
      conflict(
        (input.version ?? 0) === routeVersion(b),
        'The route changed. Check the next delivery.',
      );
      visit = await recordVisit(b, input, compute);
      if (complete(visit)) {
        const base = (await compute(visit.trip)).optimized;
        const t = deliveryTimeline(visit, base, roadPoints);
        visit.totals = { meters: t.distance, seconds: t.seconds, liters: t.liters, cost: t.cost };
      }
    }
    desk.snapshot();
    db.exec('BEGIN IMMEDIATE');
    try {
      let s = read();
      if (upload) {
        conflict(
          (s?.pool.id ?? null) === input.previous,
          'Another upload changed the pool. Review it before uploading again.',
        );
        conflict(
          !s || !hasActive(s.pool),
          'Finish or release all active batches before replacing this pool.',
        );
        s = {
          pool: { id: randomUUID(), revision: 0, trip: upload, batches: [] },
          owners: {},
          arrivals: {},
        };
        const time = now();
        upload.stops.forEach((_, i) => {
          s!.arrivals![i] = time;
        });
        for (const e of fleet.online()) {
          if (e.declined.length) {
            e.declined = [];
            fleet.save(e);
          }
        }
      } else {
        conflict(s, 'The warehouse has not uploaded packages yet.');
        const { pool, owners } = s;
        if (incoming) {
          const depot = pool.trip.stops[0],
            added = incoming.stops.slice(1);
          conflict(
            input.pool === pool.id && input.count === pool.trip.stops.length,
            'This pool changed. Review the latest packages.',
          );
          check(
            incoming.stops[0].lat === depot.lat && incoming.stops[0].lng === depot.lng,
            'Use the same warehouse coordinates.',
          );
          check(
            pool.trip.stops.length + added.length <= 51,
            'This pool can hold up to 50 packages.',
          );
          // Each incoming row gets a fresh manifest ID. Active riders keep
          // their original batches and are excluded from these later arrivals.
          const extra = added.map((_, i) => pool.trip.stops.length + i);
          const excluded = (s.excluded ??= {});
          for (const b of pool.batches)
            if (!complete(b)) {
              const owner = owners[b.id];
              excluded[owner] = [...(excluded[owner] ?? []), ...extra];
            }
          const time = now(),
            arrivals = (s.arrivals ??= {});
          extra.forEach((i) => (arrivals[i] = time));
          pool.trip.stops.push(...added);
        } else if (input.action === 'accept') {
          conflict(input.pool === pool.id, 'This pool has changed. Review the new suggestion.');
          conflict(
            !pool.batches.some((b) => owners[b.id] === key && !complete(b)),
            'Finish or release your current batch first.',
          );
          const rider = parseRider(input.rider);
          const ids = input.ids;
          check(
            Array.isArray(ids) && ids.length > 0 && ids.length <= 50 && ids.every(Number.isInteger),
            'Invalid batch.',
          );
          const valid = vehicleError(batchTrip(pool, [], rider));
          check(!valid, valid);
          const ticket = desk.validate(s, key, input.offerId);
          sameVehicle(ticket.rider, rider);
          const candidates = ticket.match.ids;
          const offer = first ?? ticket.offer;
          conflict(
            signature(offer.ids) === signature(ids) &&
              (!first || input.basis === signature(candidates)),
            'This offer changed. Review the latest suggestion.',
          );
          desk.respond(ticket.rider, s, ticket.ticket, offer.ids, 'accepted');
          const trip = batchTrip(pool, offer.ids, rider);
          if (first) trip.loop = first.loop;
          const error = vehicleError(trip);
          check(!error, error);
          const id = randomUUID();
          pool.batches.push({
            ...assign(trip, rider.name),
            id,
            ids: offer.ids,
            planned: first ? true : undefined,
            trip,
          });
          owners[id] = key;
        } else {
          const b = pool.batches.find((b) => b.id === input.batch && owners[b.id] === key);
          conflict(b && !complete(b), 'This reservation has changed. Refresh your batch.');
          if (input.action === 'release') {
            conflict(!b.order, 'A started batch cannot be released.');
            pool.batches = pool.batches.filter((x) => x.id !== b.id);
            delete owners[b.id];
          } else if (input.action === 'start' && order) {
            conflict(!b.order, 'This batch is already on the road.');
            Object.assign(b, departure ?? startDelivery(b, order));
          } else if (input.action === 'beginRound') {
            const rounds = b.rounds ?? [];
            conflict(
              pendingRound(rounds)?.from === input.visit && history(b).length === input.visit,
              'This reattempt round has already started or changed.',
            );
            b.rounds = startRound(rounds);
          } else if ((input.action === 'priority' || input.action === 'incident') && visit) {
            conflict(
              input.version === routeVersion(b) && input.visit === history(b).length,
              'This trip changed. Review your route.',
            );
            Object.assign(b, visit);
          } else if (visit) {
            conflict((input.version ?? 0) === routeVersion(b), 'Another tab changed the route.');
            // The solver may have yielded to another request for this same rider.
            conflict(
              history(b).length === history(visit).length - Number(!visit.returned),
              'Another tab recorded this attempt. Refresh your trip.',
            );
            Object.assign(b, visit);
          } else check(false, 'Unknown pool operation.');
        }
        pool.revision++;
      }
      if (input.action === 'release' || (visit && complete(visit))) {
        const entry = fleet.online().find((v) => v.id === key);
        if (entry) {
          entry.since = now();
          fleet.save(entry);
        }
      }
      put.run(JSON.stringify(s));
      desk.commit(desk.reconcile(s));
      res.json(view(s, key));
    } catch (error) {
      if (db.isTransaction !== false) db.exec('ROLLBACK');
      throw error;
    }
  });
  return db;
}
