import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Papa from 'papaparse';
import { api } from '../runtime.ts';
import { poolApi } from '../pool.ts';
import { plan } from '../network.ts';
import type { Stop } from '../shared.ts';
import {
  available,
  poolTotals,
  packageStatus,
  suggestions,
  type Pool,
  type PoolView,
  type Rider,
} from '../src/matching.ts';
import { extendRoute } from '../src/attempts.ts';
import { presets, complete, needsDepot, remainingLoad } from '../src/manifest.ts';

const stops = Papa.parse<Stop>(readFileSync('public/stops.csv', 'utf8'), {
  header: true,
  dynamicTyping: true,
  skipEmptyLines: true,
}).data;
const trip = {
  stops,
  loop: true,
  start: '09:00',
  speed: 22,
  efficiency: 14,
  service: 3,
  price: 102,
};
const pool: Pool = { id: 'test', revision: 0, trip, batches: [] };
const rider: Rider = {
  name: 'Aryan',
  vehicle: { ...presets[1], condition: 'Good', traffic: 'Clear', availableKg: 50 },
  price: 102,
  speed: 22,
  efficiency: 50,
};
test('fits the sample into nearby motorcycle and scooter loads without splitting parcels', () => {
  for (const max of [1, 5, 19.5, 30, 50, 100, 500]) {
    const results = suggestions(pool, max);
    if (max < 5) assert.equal(results.length, 0);
    else assert.ok(results.length);
    assert.deepEqual(results, suggestions(pool, max));
    assert.equal(new Set(results.map((o) => o.ids.join(','))).size, results.length);
    for (const o of results) {
      assert.equal(
        o.weight,
        o.ids.reduce((s, id) => s + stops[id].weight_kg!, 0),
      );
      assert.ok(o.weight <= max && o.span <= 1500 && !o.ids.includes(0));
      assert.equal(new Set(o.ids).size, o.ids.length);
    }
  }
  assert.equal(suggestions(pool, 50)[0].weight, 50);
  assert.equal(suggestions(pool, 30)[0].weight, 30);
  assert.equal(suggestions(pool, 500)[0].weight, 100);
});
test('coordinates drive clustering even with interleaved CSV rows and duplicate destinations', () => {
  const rows = [
    stops[0],
    ...[0, 0.03, 0.03, 0].map((lng) => ({ name: 'Customer', lat: 12, lng, weight_kg: 0.15 })),
  ];
  const p = { ...pool, trip: { ...trip, stops: rows } };
  assert.deepEqual(
    suggestions(p, 0.3).map((b) => b.ids),
    [
      [1, 4],
      [2, 3],
    ],
  );
  assert.equal(suggestions(p, 0.29)[0].weight, 0.15);
  assert.equal(suggestions(p, 0.14).length, 0);
});
async function serve(path: string) {
  let closeDb: () => void;
  const app = api('/api/route', plan, (app) => {
    const db = poolApi(app, path, plan);
    closeDb = () => db.close();
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  async function request(key: string, data?: unknown) {
    const res = await fetch('http://127.0.0.1:' + port + '/api/pool', {
      method: data ? 'POST' : 'GET',
      headers: { 'X-RouteX-Rider': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    const view = (await res.json()) as PoolView;
    return { status: res.status, view, pool: view.pool! };
  }
  return {
    request,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      closeDb();
    },
  };
}
test('concurrent claims have exactly one winner, stale offers cannot overwrite a batch', async (t) => {
  const { request, close } = await serve(':memory:');
  t.after(close);
  const a = randomUUID(),
    b = randomUUID();
  const upload = await request(a, { action: 'publish', trip, previous: null });
  assert.equal(upload.status, 200);
  const cmd = {
    action: 'accept',
    rider,
    pool: upload.pool.id,
    ids: suggestions(upload.pool, 50)[0].ids,
  };
  const claims = await Promise.all([request(a, cmd), request(b, cmd)]);
  assert.deepEqual(claims.map((c) => c.status).sort(), [200, 409]);
  const [owner, other] = claims[0].status === 200 ? [a, b] : [b, a];
  const before = await request(owner);
  const batch = before.view.mine!;
  assert.ok(batch);
  assert.equal((await request(other)).view.mine, undefined);
  assert.equal((await request(other, { action: 'release', batch })).status, 409);
  assert.equal(
    (await request(other, { action: 'publish', trip, previous: upload.pool.id })).status,
    409,
  );
  const next = suggestions(before.pool, 50)[0];
  assert.ok(next.ids.every((i) => !cmd.ids.includes(i)));
  assert.equal((await request(owner, { ...cmd, ids: next.ids })).status, 409);
  assert.equal((await request(other, { ...cmd, ids: next.ids })).status, 200);
  const released = await request(owner, { action: 'release', batch });
  assert.deepEqual(available(released.pool), cmd.ids);
  assert.equal(poolTotals(released.pool).weight, 50);
});
test('validation protects the current pool and checks actual vehicle capacity server-side', async (t) => {
  const { request, close } = await serve(':memory:');
  t.after(close);
  const a = randomUUID();
  const original = await request(a, { action: 'publish', trip, previous: null });
  const id = original.pool.id;
  for (const weight_kg of [0, -1, null]) {
    const response = await request(a, {
      action: 'publish',
      previous: id,
      trip: { ...trip, stops: [stops[0], { ...stops[1], weight_kg }] },
    });
    assert.equal(response.status, 400);
  }
  assert.equal((await request(a)).pool.id, id);
  const cmd = { action: 'accept', pool: id, ids: available(original.pool) };
  assert.equal((await request(a, { ...cmd, rider })).status, 409);
  assert.equal(
    (
      await request(a, {
        ...cmd,
        rider: { ...rider, vehicle: { ...rider.vehicle, availableKg: 100 } },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request(a, {
        ...cmd,
        rider: { ...rider, vehicle: { ...rider.vehicle, capacity: null, availableKg: undefined } },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request(a, {
        ...cmd,
        rider: {
          ...rider,
          vehicle: { ...rider.vehicle, name: 'Custom', capacity: null, availableKg: 100 },
        },
      })
    ).status,
    200,
  );
});
test('restarts preserve reservations and confirmed stops, then a second trip uses only remaining packages', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'routex-pool-'));
  const path = join(dir, 'test.sqlite');
  let server = await serve(path);
  t.after(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const a = randomUUID();
  const { pool } = await server.request(a, { action: 'publish', trip, previous: null });
  const cmd = { action: 'accept', pool: pool.id, rider, ids: suggestions(pool, 50)[0].ids };
  const batch = (await server.request(a, cmd)).view.mine;
  const start = await server.request(a, { action: 'start', batch });
  const order = start.pool.batches[0].order!;
  assert.equal(order.length, cmd.ids.length);
  assert.equal((await server.request(a, { action: 'release', batch })).status, 409);
  const confirm = (stop: number) => server.request(a, { action: 'confirm', batch, stop });
  assert.equal((await confirm(order[1])).status, 409);
  await confirm(order[0]);
  await server.close();
  server = await serve(path);
  const restored = await server.request(a);
  assert.equal(restored.view.mine, batch);
  assert.equal(packageStatus(restored.pool, cmd.ids[order[0] - 1]), 'Delivered');
  assert.equal(poolTotals(restored.pool).delivered, 1);
  assert.equal((await confirm(order[0])).status, 409);
  for (const i of order.slice(1)) assert.equal((await confirm(i)).status, 200);
  const finish = await confirm(0);
  assert.ok(complete(finish.pool.batches[0]));
  const next = suggestions(finish.pool, 50)[0];
  assert.ok(next.ids.every((i) => !cmd.ids.includes(i)));
  const accepted = await server.request(a, { ...cmd, ids: next.ids });
  assert.equal(accepted.status, 200);
  assert.notEqual(accepted.view.mine, batch);
});

test('Optimized rounds survive a restart, enforce the third attempt and force a return on a one-way trip', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'routex-attempts-'));
  const path = join(dir, 'test.sqlite');
  let server = await serve(path);
  t.after(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const key = randomUUID();
  const send = (cmd?: unknown) => server.request(key, cmd);
  const upload = await send({ action: 'publish', previous: null, trip: { ...trip, loop: false } });
  const ids = suggestions(upload.pool, 50)[0].ids;
  const batch = (await send({ action: 'accept', rider, pool: upload.pool.id, ids })).view.mine!;
  const start = (await send({ action: 'start', batch })).pool.batches[0];
  const order = start.order!;
  const [a, b, ...rest] = order;
  const log = (visit: number, stop: number, outcome: string, reason?: string) =>
    send({ action: 'confirm', batch, visit, stop, outcome, reason, wait: visit + 1 });
  assert.equal((await log(0, a, 'failed')).status, 400);
  assert.equal((await log(0, a, 'returned')).status, 400);
  assert.equal((await log(0, b, 'retry')).status, 409);
  const simultaneous = await Promise.all([log(0, a, 'retry'), log(0, a, 'retry')]);
  assert.deepEqual(simultaneous.map((r) => r.status).sort(), [200, 409]);
  const second = await log(1, b, 'retry');
  assert.deepEqual(second.pool.batches[0].order, [...order, a, b]);
  assert.equal(packageStatus(second.pool, ids[a - 1]), 'Reattempt');
  assert.equal(poolTotals(second.pool).delivered, 0);
  await server.close();
  server = await serve(path);
  const restored = (await send()).pool.batches[0];
  assert.deepEqual(restored.order, [...order, a, b]);
  assert.equal(restored.attempts?.[1].wait, 2);
  assert.equal(remainingLoad(restored), 50);
  for (const [i, id] of rest.entries())
    assert.equal((await log(i + 2, id, 'delivered')).status, 200);
  const n = order.length;
  const scheduled = (await send()).pool.batches[0];
  assert.equal(scheduled.rounds?.length, 1);
  assert.equal(scheduled.rounds?.[0].count, 2);
  assert.equal(scheduled.rounds?.[0].wait, undefined);
  assert.ok(scheduled.rounds![0].meters <= scheduled.rounds![0].fifoMeters + 0.001);
  const [first, secondStop] = scheduled.order!.slice(n);
  assert.deepEqual(new Set([first, secondStop]), new Set([a, b]));
  const begin = (visit: number) => send({ action: 'beginRound', batch, visit });
  assert.equal((await log(n, first, 'delivered')).status, 409);
  assert.equal((await begin(n - 1)).status, 409);
  await server.close();
  server = await serve(path);
  assert.deepEqual((await send()).pool.batches[0].rounds, scheduled.rounds);
  assert.equal((await begin(n)).status, 200);
  assert.equal((await begin(n)).status, 409);
  assert.equal((await log(n, secondStop, 'delivered')).status, 409);
  assert.equal((await log(n, first, 'retry')).status, 200);
  assert.equal((await log(n + 1, secondStop, 'delivered')).status, 200);
  assert.equal((await begin(n + 2)).status, 200);
  assert.equal((await log(n + 2, first, 'retry')).status, 409);
  const fail = await log(n + 2, first, 'failed', 'Incorrect address');
  const job = fail.pool.batches[0];
  assert.equal(packageStatus(fail.pool, ids[first - 1]), 'Return pending');
  assert.equal(job.attempts?.at(-1)?.reason, 'Incorrect address');
  assert.equal(complete(job), false);
  assert.equal(remainingLoad(job), job.trip.stops[first].weight_kg);
  const base = await plan(job.trip);
  const route = extendRoute(base.optimized, job.order!, needsDepot(job), job.tail);
  assert.deepEqual(route.order, [0, ...order, first, secondStop, first, 0]);
  for (const [i, leg] of route.legs.entries()) {
    assert.equal(leg.path[0], base.snapped[route.order[i]].node);
    assert.equal(leg.path.at(-1), base.snapped[route.order[i + 1]].node);
  }
  assert.equal((await log(n + 3, 0, 'delivered')).status, 400);
  const finish = await log(n + 3, 0, 'returned');
  assert.equal(packageStatus(finish.pool, ids[first - 1]), 'Returned');
  assert.equal(complete(finish.pool.batches[0]), true);
  assert.equal(remainingLoad(finish.pool.batches[0]), 0);
  assert.equal(poolTotals(finish.pool).claimed, 0);
  assert.equal(poolTotals(finish.pool).returned, 1);
  assert.equal(poolTotals(finish.pool).delivered, order.length - 1);
  assert.equal((await log(n + 3, 0, 'returned')).status, 409);
});
