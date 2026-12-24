import { readFileSync } from 'node:fs';
import Papa from 'papaparse';
import { info, plan } from '../network.ts';
import type { Stop } from '../shared.ts';
const stops = Papa.parse<Stop>(readFileSync('public/stops.csv', 'utf8'), {
  header: true,
  skipEmptyLines: true,
  dynamicTyping: true,
}).data;
console.log('Offline network', info);
let seed = 182;
function reorder() {
  const s = stops.slice();
  for (let i = s.length - 1; i > 1; i--) {
    seed = (seed * 48271) % 2147483647;
    const j = 1 + (seed % i);
    [s[i], s[j]] = [s[j], s[i]];
  }
  return s;
}
interface Trial {
  run: number;
  originalKm: number;
  nearestKm: number;
  twoOptKm: number;
  bestKm: number;
  savedPct: number;
  ms: number;
}
const trials: Trial[] = [];
for (let run = 0; run <= 15; run++) {
  const order = run ? reorder() : stops;
  const start = performance.now();
  const r = await plan({ stops: order, loop: true });
  const ms = performance.now() - start;
  const a = r.original.meters,
    b = r.optimized.meters;
  trials.push({
    run,
    originalKm: +(a / 1000).toFixed(2),
    nearestKm: +(r.nearestMeters / 1000).toFixed(2),
    twoOptKm: +(r.twoOptMeters / 1000).toFixed(2),
    bestKm: +(b / 1000).toFixed(2),
    savedPct: a ? +(100 * (1 - b / a)).toFixed(1) : 0,
    ms: +ms.toFixed(2),
  });
}
console.table(trials);
const median = (k: keyof Trial) =>
  trials
    .slice(1)
    .map((t) => t[k])
    .sort((a, b) => a - b)[7];
console.log('Run 0 uses the CSV order. Median of the other 15 seeded orders', {
  originalKm: median('originalKm'),
  bestKm: median('bestKm'),
  savedPct: median('savedPct'),
  ms: median('ms'),
});
console.log(
  'Time includes snapping, solver startup, graph transfer, all algorithms and output decoding.',
);
