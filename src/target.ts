import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

export type Counts = { orders: number; messages: number; totalStock: number };
export interface Target {
  readonly baseURL: string;
  start(): Promise<void>; // Reset a stopped target, then start and await readiness.
  stop(): Promise<void>;
  counts(): Promise<Counts>;
}

export function localURL(input: string, base?: string): URL {
  const url = new URL(input, base);
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Error(`Refusing non-local target: ${url.origin}`);
  }
  return url;
}

const baseURL = 'http://localhost:4100';
export function targetStdio(server: boolean, quiet: boolean) {
  return [server ? 'pipe' : 'ignore', quiet ? 'ignore' : 'inherit', quiet ? 'pipe' : 'inherit'] as const;
}
function launch(file: string, cwd: string | URL, quiet: boolean) {
  const server = file === 'dist/server.js';
  const args = server ? ['--import', new URL('./watch-parent.ts', import.meta.url).href, file] : [file];
  const child = spawn(process.execPath, args, {
    cwd, timeout: server ? 0 : 30000,
    env: { NODE_ENV: 'test', SystemRoot: process.env.SystemRoot },
    stdio: [...targetStdio(server, quiet)],
  });
  let stderr = '';
  child.stderr?.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-8192); });
  return { child, stderr: () => stderr, done: once(child, 'close').then(([code]) => code as number | null) };
}

function checkStopped(): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(4100, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error('Stop the server on port 4100 before resetting Moonlight Snacks.'));
    });
    socket.once('error', error => {
      if ((error as NodeJS.ErrnoException).code === 'ECONNREFUSED') resolve();
      else reject(error);
    });
  });
}

async function counts(): Promise<Counts> {
  const response = await fetch(localURL('/api/debug/counts', baseURL), {
    redirect: 'error', signal: AbortSignal.timeout(1500),
  });
  if (!response.ok) throw new Error(`Counts returned ${response.status}`);
  return await response.json() as Counts;
}

async function ready(server: ReturnType<typeof launch>) {
  const exited = server.done.then(code => { throw new Error(server.stderr() || `Server exited during startup (${code})`); });
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const available = counts().then(() => true, () => false);
    if (await Promise.race([available, exited])) return;
    await Promise.race([sleep(100), exited]);
  }
  throw new Error('Moonlight Snacks did not become ready');
}

export function moonlightSnacks(cwd: string | URL = new URL('../../moonlight-snacks/', import.meta.url), quiet = false): Target {
  let server: ReturnType<typeof launch> | undefined;
  async function stop() {
    if (!server) return;
    const current = server;
    server = undefined;
    current.child.kill();
    await current.done;
  }
  return {
    baseURL, counts, stop,
    async start() {
      await stop();
      await checkStopped();
      const reset = launch('reset.ts', cwd, quiet);
      if (await reset.done !== 0) throw new Error(reset.stderr() || 'Reset failed');
      server = launch('dist/server.js', cwd, quiet);
      try {
        await ready(server);
      } catch (error) {
        await stop();
        throw error;
      }
    },
  };
}
