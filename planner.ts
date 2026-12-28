import { meters } from './shared.ts';
import { roadMatrix, roadPoints, plan } from './network.ts';
import { makeTimeline } from './src/simulation.ts';
import { totalLoad, presets } from './src/manifest.ts';
import {
  radius,
  batchTrip,
  suggestions,
  signature,
  type Pool,
  type Rider,
  type TripEstimate,
  type TripPlan,
} from './src/matching.ts';

const grams = (kg: number) => Math.round(kg * 1000);
type Groups = number[][];

// Local indices are 1-based (0 is the hub). A feasible group has a member
// within the matching radius of every other parcel in that group.
export function partition(
  weights: number[],
  d: number[][],
  near: boolean[][],
  capacity: number,
  loop: boolean,
  baseline: Groups,
): Groups {
  const n = weights.length - 1;
  if (n > 12) return improve(weights, d, near, capacity, baseline);
  const size = 1 << n;
  const idx = (bit: number) => 32 - Math.clz32(bit);
  const masks = near.map((row) => row.reduce((m, x, j) => (x && j ? m | (1 << (j - 1)) : m), 0));
  const load = new Float64Array(size);
  const dp = new Float64Array(size * n).fill(Infinity);
  const closed = new Float64Array(size).fill(Infinity);
  const open = new Float64Array(size).fill(Infinity);
  // Held–Karp on subsets. Even a geographically infeasible subset may be
  // part of a feasible group if another parcel becomes its centre.
  for (let mask = 1; mask < size; mask++) {
    const bit = mask & -mask;
    load[mask] = load[mask ^ bit] + weights[idx(bit)];
    if (load[mask] > capacity) continue;
    let possible = false,
      end = Infinity,
      back = Infinity;
    for (let bits = mask; bits; bits &= bits - 1) {
      const last = bits & -bits,
        j = idx(last),
        prev = mask ^ last;
      if ((masks[j] & mask) === mask) possible = true;
      let best = prev ? Infinity : d[0][j];
      for (let other = prev; other; other &= other - 1) {
        const i = idx(other & -other);
        best = Math.min(best, dp[prev * n + i - 1] + d[i][j]);
      }
      dp[mask * n + j - 1] = best;
      end = Math.min(end, best);
      back = Math.min(back, best + d[j][0]);
    }
    if (possible) {
      open[mask] = end;
      closed[mask] = back;
    }
  }
  // Combine disjoint trips. Break symmetric partitions by fixing the lowest
  // remaining bit. Only the final trip may omit its return to the hub.
  const count = new Uint8Array(size).fill(255);
  const total = new Float64Array(size).fill(Infinity);
  const take = new Int32Array(size);
  total[0] = count[0] = 0;
  for (let m = 1; m < size; m++) {
    const last = m === size - 1 && !loop;
    for (let g = m; g; g = (g - 1) & m) {
      if (!last && !(g & (m & -m))) continue;
      const rest = m ^ g;
      const cost = last ? open[g] : closed[g];
      if (!Number.isFinite(cost)) continue;
      const distance = total[rest] + cost;
      const trips = count[rest] + 1;
      if (trips < count[m] || (trips === count[m] && distance < total[m] - 1e-6)) {
        count[m] = trips;
        total[m] = distance;
        take[m] = g;
      }
    }
  }
  const groups: Groups = [];
  for (let m = size - 1; m; m ^= take[m]) {
    if (!take[m]) throw Error('No feasible trip grouping.');
    const group: number[] = [];
    for (let bits = take[m]; bits; bits &= bits - 1) group.push(idx(bits & -bits));
    groups.unshift(group);
  }
  return groups;
}

// Larger manifests use best-fit decreasing, then bounded relocations and
// swaps. Score candidates cheaply with directed nearest-neighbour tours.
// Re-evaluate both finalists with the native solver before offering a trip.
function improve(w: number[], d: number[][], near: boolean[][], limit: number, baseline: Groups) {
  const sum = (g: number[]) => g.reduce((s, id) => s + w[id], 0);
  const fits = (g: number[]) =>
    !g.length || (sum(g) <= limit && g.some((c) => g.every((id) => near[c][id])));
  const cost = (g: number[]) => {
    const todo = new Set(g);
    let at = 0,
      m = 0;
    while (todo.size) {
      let best = -1;
      for (const id of todo) if (best < 0 || d[at][id] < d[at][best]) best = id;
      m += d[at][best];
      at = best;
      todo.delete(best);
    }
    return m + d[at][0];
  };
  const packed: Groups = [];
  for (const id of w
    .map((_, i) => i)
    .slice(1)
    .sort((a, b) => w[b] - w[a] || d[0][b] - d[0][a])) {
    const target = packed
      .filter((g) => fits([...g, id]))
      .sort((a, b) => sum(b) - sum(a) || cost([...a, id]) - cost([...b, id]))[0];
    if (target) target.push(id);
    else packed.push([id]);
  }
  const length = (g: Groups) => g.reduce((s, x) => s + cost(x), 0);
  const groups =
    baseline.length < packed.length ||
    (baseline.length === packed.length && length(baseline) < length(packed))
      ? baseline.map((g) => g.slice())
      : packed;
  for (let pass = 0; pass < 12; pass++) {
    const before = groups.map(cost);
    let best = 1e-6,
      move: Groups | undefined;
    for (const [i, a] of groups.entries())
      for (const [j, b] of groups.entries()) {
        if (i === j) continue;
        for (const from of a)
          for (const to of [0, ...(i < j ? b : [])]) {
            const x = a.filter((k) => k !== from),
              y = b.filter((k) => k !== to);
            if (to) x.push(to);
            y.push(from);
            if (!fits(x) || !fits(y)) continue;
            const gain = before[i] + before[j] - cost(x) - cost(y) + (!x.length ? 1e9 : 0);
            if (gain > best) {
              best = gain;
              move = groups.map((g, k) => (k === i ? x : k === j ? y : g)).filter((g) => g.length);
            }
          }
      }
    if (!move) break;
    groups.splice(0, groups.length, ...move);
  }
  return groups;
}

export async function planTrips(
  pool: Pool,
  rider: Rider,
  candidates: number[],
  compare = true,
): Promise<TripPlan> {
  const cap = rider.vehicle.availableKg!;
  const stops = pool.trip.stops;
  const eligible = candidates.filter((id) => stops[id].weight_kg! <= cap);
  const skipped = candidates.filter((id) => !eligible.includes(id));
  const ids = [0, ...eligible];
  const locations = ids.map((id) => stops[id]);
  const near = locations.map((a) =>
    locations.map((b) => meters([a.lat, a.lng], [b.lat, b.lng]) <= radius),
  );
  const exact = eligible.length <= 12;
  const basis = signature(candidates);
  const baseline: Groups = [];
  let left = eligible;
  while (left.length) {
    const batch = suggestions(pool, cap, left)[0].ids;
    baseline.push(batch);
    left = left.filter((id) => !batch.includes(id));
  }
  const cache = new Map<string, TripEstimate>();
  async function evaluate(groups: Groups) {
    const trips: TripEstimate[] = [];
    for (const [index, group] of groups.entries()) {
      const sorted = group.slice().sort((a, b) => a - b);
      const loop = pool.trip.loop || index < groups.length - 1;
      const key = signature(sorted) + loop;
      if (!cache.has(key)) {
        const trip = { ...batchTrip(pool, sorted, rider), loop };
        const route = (await plan(trip)).optimized;
        const t = makeTimeline(route, roadPoints, trip);
        cache.set(key, {
          ids: sorted,
          loop,
          path: t.ids,
          pins: t.legs.filter((l) => l.stop).map((l) => t.ids[l.end]),
          weight: totalLoad(trip.stops),
          order: route.order.filter(Boolean).map((i) => sorted[i - 1]),
          meters: route.meters,
          seconds: t.seconds,
          liters: t.liters,
          cost: t.cost,
        });
      }
      trips.push(cache.get(key)!);
    }
    return trips;
  }
  const original = await evaluate(baseline);
  const distance = (a: TripEstimate[]) => a.reduce((s, t) => s + t.meters, 0);
  let trips = original;
  if (baseline.length > 1) {
    const matrix = await roadMatrix(locations);
    const groups = partition(
      locations.map((s) => grams(s.weight_kg!)),
      matrix,
      near,
      grams(cap),
      pool.trip.loop,
      baseline.map((g) => g.map((id) => ids.indexOf(id))),
    );
    const candidate = await evaluate(groups.map((g) => g.map((i) => ids[i])));
    if (
      candidate.length < original.length ||
      (candidate.length === original.length && distance(candidate) < distance(original) - 1e-6)
    )
      trips = candidate;
  }
  const result: TripPlan = {
    basis,
    trips,
    skipped,
    exact,
    baseline: { meters: distance(original), count: original.length },
  };
  // A feasible single-trip alternative uses the same speed, condition, fuel
  // price and traffic. Preset mileage is illustrative, not a vehicle quote.
  if (compare && (skipped.length || trips.length > 1)) {
    const load = totalLoad([stops[0], ...candidates.map((i) => stops[i])]);
    const big = presets.find((p) => p.capacity >= load);
    if (big) {
      const vehicle = { ...rider.vehicle, ...big, availableKg: big.capacity };
      const trip = batchTrip(pool, candidates, { ...rider, vehicle, efficiency: big.mileage });
      const t = makeTimeline((await plan(trip)).optimized, roadPoints, trip);
      result.alternative = {
        name: big.name,
        capacity: big.capacity,
        meters: t.distance,
        count: candidates.length,
        cost: t.cost,
        seconds: t.seconds,
      };
    }
  }
  return result;
}
