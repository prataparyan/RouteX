import { plan } from './network.ts';
import { poolApi } from './pool.ts';
import { join } from 'node:path';
import { api, start, root } from './runtime.ts';
import { routeEndpoint } from './shared.ts';

await start(
  api(routeEndpoint, plan, (app) =>
    poolApi(app, process.env.ROUTEX_DB || join(root, 'routex.sqlite'), plan),
  ),
  Number(process.env.PORT || 4220),
  'RouteX',
);
