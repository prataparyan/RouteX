import { plan } from './network.ts';
import { poolApi } from './pool.ts';
import { join } from 'node:path';
import { api, start, root } from './runtime.ts';
import { routeEndpoint } from './shared.ts';

function setting(name: string, fallback: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value <= 0 || value > 86400)
    throw Error(name + ' must be a whole number between 1 and 86400.');
  return value;
}
const duration = setting('ROUTEX_OFFER_SECONDS', 45);
await start(
  api(routeEndpoint, plan, (app) =>
    poolApi(app, process.env.ROUTEX_DB || join(root, 'routex.sqlite'), plan, {
      durationMs: duration * 1000,
      warningSeconds: Math.min(duration, setting('ROUTEX_WARNING_SECONDS', 10)),
      missLimit: setting('ROUTEX_MISSED_OFFERS', 2),
    }),
  ),
  Number(process.env.PORT || 4220),
  'RouteX',
);
