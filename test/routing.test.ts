import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Papa from 'papaparse';
import { plan, info } from '../network.ts';
import { solve } from '../runtime.ts';
import type { SolverResult, Stop, StreetData } from '../shared.ts';
const stops = Papa.parse<Stop>(readFileSync('public/stops.csv', 'utf8'), {
  header: true,
  dynamicTyping: true,
  skipEmptyLines: true,
}).data;
const { roads }: StreetData = JSON.parse(readFileSync('public/streets.json', 'utf8'));
const edges = new Set<string>();
for (const [, ids, dir] of roads)
  for (let i = 1; i < ids.length; i++) {
    if (dir >= 0) edges.add(ids[i - 1] + ',' + ids[i]);
    if (dir <= 0) edges.add(ids[i] + ',' + ids[i - 1]);
  }
for (const loop of [false, true]) {
  test('every leg and stop respects directed streets, return to depot = ' + loop, async () => {
    const result = await plan({ stops, loop });
    assert(info.connected > 0);
    assert(result.optimized.meters <= result.original.meters + 0.001);
    for (const route of [result.original, result.optimized]) {
      assert.equal(route.order[0], 0);
      if (loop) assert.equal(route.order.at(-1), 0);
      assert.deepEqual(
        route.order.slice(0, stops.length).sort((a, b) => a - b),
        stops.map((_, i) => i),
      );
      assert.equal(route.legs.length, route.order.length - 1);
      let length = 0;
      route.legs.forEach(({ meters, path }, i) => {
        assert.equal(path[0], result.snapped[route.order[i]].node);
        assert.equal(path.at(-1), result.snapped[route.order[i + 1]].node);
        for (let j = 1; j < path.length; j++) assert(edges.has(path[j - 1] + ',' + path[j]));
        length += meters;
      });
      assert(Math.abs(route.meters - length) < 0.01);
    }
  });
  test(
    'exact ordering vs exhaustive permutations on an asymmetric graph, loop = ' + loop,
    async () => {
      const n = 8,
        arcs: string[] = [];
      // Direct costs range from 10 to 19, so any two-hop path is longer.
      const w = (i: number, j: number) => 10 + ((i * 17 + j * 13 + i * j * 3) % 10);
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) if (i !== j) arcs.push([i, j, w(i, j)].join(' '));
      function brute(at: number, left: number[]): number {
        if (!left.length) return loop ? w(at, 0) : 0;
        return Math.min(
          ...left.map(
            (j) =>
              w(at, j) +
              brute(
                j,
                left.filter((k) => k !== j),
              ),
          ),
        );
      }
      const result: SolverResult = JSON.parse(
        await solve('8 56 8 ' + Number(loop) + '\n' + arcs.join('\n') + '\n0 1 2 3 4 5 6 7'),
      );
      assert.equal(result.exact, true);
      assert.equal(result.optimized.meters, brute(0, [1, 2, 3, 4, 5, 6, 7]));
    },
  );
}
test('indirect path is shorter and one-way return differs', async () => {
  const r: SolverResult = JSON.parse(await solve('3 4 2 1\n0 2 50\n0 1 1\n1 2 2\n2 0 7\n0 2'));
  assert.equal(r.optimized.meters, 10);
  assert.deepEqual(r.optimized.legs[0].path, [0, 1, 2]);
  assert.deepEqual(r.optimized.legs[1].path, [2, 0]);
});
test('up to 12 deliveries exact, 13–50 heuristic. Original is always available as fallback', async () => {
  for (const n of [12, 13, 50]) {
    const r = await plan({
      loop: true,
      stops: Array.from({ length: n + 1 }, (_, i) => stops[i % stops.length]),
    });
    assert.equal(r.exact, n <= 12);
    assert(r.optimized.meters <= r.original.meters + 0.0001);
    assert(r.optimized.meters <= r.nearestMeters + 0.0001);
    assert.equal(r.optimized.order.length, n + 2);
    assert.equal(new Set(r.optimized.order).size, n + 1);
  }
});
test('depot alone and co-located stops have zero length', async () => {
  for (const n of [1, 2])
    assert.equal((await plan({ stops: Array(n).fill(stops[0]), loop: true })).optimized.meters, 0);
});
test('rejects bad input and out-of-area coordinates', async () => {
  for (const invalid of [[], [null], [{ name: 'far', lat: 90, lng: 0 }], Array(52).fill(stops[0])])
    await assert.rejects(plan({ stops: invalid, loop: false }), { status: 400 });
});
