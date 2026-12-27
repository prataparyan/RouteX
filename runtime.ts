import express, { type Express, type ErrorRequestHandler } from 'express';
import { isRecord, type RouteResult } from './shared.ts';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { join } from 'node:path';
export const root = fileURLToPath(new URL('.', import.meta.url));
const bin = join(root, 'build', process.platform === 'win32' ? 'solver.exe' : 'solver');
export function requireInput(condition: unknown, message: string): asserts condition {
  if (!condition) throw Object.assign(new Error(message), { status: 400 });
}
let running = 0;
export async function solve(input: string, args: string[] = []) {
  if (running >= 6) throw Object.assign(new Error('Busy. Please retry.'), { status: 503 });
  running++;
  try {
    const task = promisify(execFile)(bin, args, { timeout: 6000, maxBuffer: 10000000 });
    task.child.stdin?.on('error', () => {});
    task.child.stdin?.end(input);
    return (await task).stdout.trim();
  } finally {
    running--;
  }
}
export function api(
  path: string,
  compute: (body: unknown) => Promise<RouteResult>,
  register?: (app: Express) => void,
) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.post<Record<string, never>, RouteResult, unknown>(path, async (req, res) => {
    res.json(await compute(req.body));
  });
  register?.(app);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown endpoint.' }));
  const handleError: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    const status = isRecord(error) && typeof error.status === 'number' ? error.status : 500;
    if (status === 500) console.error(error);
    const message =
      isRecord(error) && error.type === 'entity.parse.failed'
        ? 'Invalid JSON.'
        : status !== 500 && error instanceof Error
          ? error.message
          : 'Calculation failed. Check the server logs.';
    res.status(status).json({ error: message });
  };
  app.use(handleError);
  return app;
}
export async function start(app: Express, port: number, name: string) {
  if (process.argv.includes('--dev')) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      root,
      server: {
        middlewareMode: true,
        hmr: { port: port + 1 },
        fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/*.sqlite*'] },
      },
    });
    app.use(vite.middlewares);
  } else app.use(express.static(join(root, 'dist')));
  app.listen(port, process.env.HOST || '127.0.0.1', (error) => {
    if (error) throw error;
    console.log(name + ' → http://localhost:' + port);
  });
}
