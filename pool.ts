import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { isRecord, type RouteResult } from './shared.ts';
import { requireInput as check } from './runtime.ts';
import {
  assign,
  complete,
  confirmStop,
  startDelivery,
  validWeight,
  vehicleError,
} from './src/manifest.ts';
import {
  batchTrip,
  hasActive,
  signature,
  suggestions,
  type Pool,
  type PoolView,
  type Rider,
} from './src/matching.ts';
import type { Trip } from './src/utils.ts';

interface State {
  pool: Pool;
  owners: Record<string, string>;
}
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

// The full pool has at most 50 packages. Keeping one small snapshot per revision
// makes availability checks and all-or-nothing reservations a single transaction.
export function poolApi(
  app: Express,
  file: string,
  compute: (input: unknown) => Promise<RouteResult>,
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
  function view(s: State | undefined, key?: string): PoolView {
    if (!s) return { pool: null };
    return { pool: s.pool, mine: s.pool.batches.findLast((b) => s.owners[b.id] === key)?.id };
  }
  app.get('/api/pool', (req, res) => {
    res.set('Cache-Control', 'no-store').json(view(read(), req.get('X-RouteX-Rider')));
  });
  app.post('/api/pool', async (req, res) => {
    const input: unknown = req.body;
    check(isRecord(input), 'Expected a pool operation.');
    const key = req.get('X-RouteX-Rider');
    check(key && /^[0-9a-f-]{36}$/i.test(key), 'Choose a rider session.');
    // Never hold a database lock across a call to the road solver.
    let upload: Trip | undefined, order: number[] | undefined;
    if (input.action === 'publish') {
      upload = parseTrip(input.trip);
      await compute(upload);
    } else if (input.action === 'start') {
      const s = read();
      const b = s?.pool.batches.find((b) => b.id === input.batch && s.owners[b.id] === key);
      conflict(b && !b.order, 'This batch is no longer ready to start.');
      order = (await compute(b.trip)).optimized.order;
    }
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
        s = { pool: { id: randomUUID(), revision: 0, trip: upload, batches: [] }, owners: {} };
      } else {
        conflict(s, 'The warehouse has not uploaded packages yet.');
        const { pool, owners } = s;
        if (input.action === 'accept') {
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
          const offer = suggestions(pool, rider.vehicle.availableKg!).find(
            (o) => signature(o.ids) === signature(ids),
          );
          conflict(offer, 'This batch is no longer available. Review the latest suggestion.');
          const trip = batchTrip(pool, offer.ids, rider);
          const error = vehicleError(trip);
          check(!error, error);
          const id = randomUUID();
          pool.batches.push({ ...assign(trip, rider.name), id, ids: offer.ids, trip });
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
            Object.assign(b, startDelivery(b, order));
          } else if (input.action === 'confirm') {
            conflict(
              b.order && input.stop === (b.order[b.confirmed.length] ?? 0),
              'Only the next stop can be confirmed.',
            );
            Object.assign(b, confirmStop(b, input.stop as number));
          } else check(false, 'Unknown pool operation.');
        }
        pool.revision++;
      }
      put.run(JSON.stringify(s));
      db.exec('COMMIT');
      res.json(view(s, key));
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
  return db;
}
