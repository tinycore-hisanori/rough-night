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
function launch(file: string, cwd: string | URL) {
  const server = file === 'dist/server.js';
  const args = server ? ['--import', new URL('./watch-parent.ts', import.meta.url).href, file] : [file];
  const child = spawn(process.execPath, args, {
    cwd, timeout: server ? 0 : 30000,
    env: { NODE_ENV: 'test', SystemRoot: process.env.SystemRoot },
    stdio: [server ? 'pipe' : 'ignore', 'inherit', 'inherit'],
  });
  return { child, done: once(child, 'close').then(([code]) => code as number | null) };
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

async function ready(done: Promise<number | null>) {
  const exited = done.then(code => { throw new Error(`Server exited during startup (${code})`); });
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const available = counts().then(() => true, () => false);
    if (await Promise.race([available, exited])) return;
    await Promise.race([sleep(100), exited]);
  }
  throw new Error('Moonlight Snacks did not become ready');
}

export function moonlightSnacks(cwd: string | URL = new URL('../../moonlight-snacks/', import.meta.url)): Target {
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
      if (await launch('reset.ts', cwd).done !== 0) throw new Error('Reset failed');
      server = launch('dist/server.js', cwd);
      try {
        await ready(server.done);
      } catch (error) {
        await stop();
        throw error;
      }
    },
  };
}
