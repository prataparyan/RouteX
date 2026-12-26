import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { plan } from '../network.ts';
import { api } from '../runtime.ts';
import { routeEndpoint, type RouteRequest, type RouteResult } from '../shared.ts';

test('route endpoint validates JSON and returns a round trip with snapped vertices', async (t) => {
  const server = api(routeEndpoint, plan).listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const url = 'http://127.0.0.1:' + address.port + routeEndpoint;
  const post = (body: string) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });

  const input: RouteRequest = {
    stops: [
      { name: 'Hub', lat: 12.97065, lng: 77.6326 },
      { name: 'Drop', lat: 12.97016, lng: 77.6465 },
    ],
    loop: true,
  };
  for (const body of [
    '{',
    '[]',
    JSON.stringify({ ...input, loop: 'false' }),
    JSON.stringify({ ...input, stops: [{ ...input.stops[0], lat: '12.97065' }] }),
  ]) {
    const response = await post(body);
    assert.equal(response.status, 400);
    const error: { error: string } = await response.json();
    assert.equal(typeof error.error, 'string');
  }

  const response = await post(JSON.stringify(input));
  assert.equal(response.status, 200);
  const result: RouteResult = await response.json();
  assert.deepEqual(result.optimized.order, [0, 1, 0]);
  assert.equal(result.exact, true);
  assert.equal(result.snapped.length, input.stops.length);
  assert.equal(result.optimized.legs[0].path[0], result.snapped[0].node);
  assert.equal(result.optimized.legs[1].path.at(-1), result.snapped[0].node);
  const origin = result.optimized.legs[0].path[1];
  const update = { ...input, dispatch: { origin, priority: 1, disruptions: [] } };
  const changed = await post(JSON.stringify(update));
  assert.equal(changed.status, 200);
  const rerouted: RouteResult = await changed.json();
  assert.ok(rerouted.rerouted);
  assert.equal(rerouted.optimized.legs[0].path[0], origin);
  assert.equal(rerouted.optimized.legs[1].path.at(-1), result.snapped[0].node);
  const rejected = await post(
    JSON.stringify({ ...update, dispatch: { ...update.dispatch, priority: 2 } }),
  );
  assert.equal(rejected.status, 400);
});
