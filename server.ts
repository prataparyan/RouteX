import { plan } from './network.ts';
import { api, start } from './runtime.ts';
import { routeEndpoint } from './shared.ts';

await start(api(routeEndpoint, plan), Number(process.env.PORT || 4220), 'RouteX');
