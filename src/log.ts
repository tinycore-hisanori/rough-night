import { appendFileSync, existsSync, linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plan } from './agents.ts';
import type { Result } from './crew.ts';
import type { Call } from './tirion.ts';

export type Entry = {
  time: string; workMs: number; case: string; step: string; status: string;
  target?: string; crewCommit?: string; before?: string; after?: string; node?: string; omega?: string;
  budget?: number; pace?: number; publish?: boolean; stoppedMs?: number; report?: string; why?: string;
  batch?: Plan[]; result?: Result; follow?: Plan; call?: Call;
};
export function why(error: unknown) {
  const stderr = (error as { stderr?: string } | null)?.stderr;
  let text = stderr?.toString().trim() || (error instanceof Error ? error.message : String(error));
  const values = Object.values(process.env).filter((v): v is string => !!v).sort((a, b) => b.length - a.length);
  for (const value of values) text = text.replaceAll(value, '[redacted]');
  return text.replace(/[\s\x00-\x1f]+/g, ' ').trim().slice(-300) || 'Unknown failure';
}

export function nightPath(id: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) throw new Error('Invalid night id');
  return join('runs', id);
}
export function entries(root: string): Entry[] {
  const path = join(root, 'night.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').flatMap(line => {
    if (!line) return [];
    try { return [JSON.parse(line)]; } catch { return []; } // torn last write after a kill
  });
}
export function journal(root: string, previous: Entry[]) {
  const last = previous.at(-1);
  const start = performance.now();
  const work = () => (last?.workMs ?? 0) + Math.round(performance.now() - start);
  const path = join(root, 'night.jsonl');
  if (existsSync(path)) appendFileSync(path, '\n');
  function log(id: string, step: string, status: string, data: Partial<Entry> = {}) {
    const row = { ...data, time: new Date().toISOString(), workMs: work(), case: id, step, status };
    appendFileSync(path, JSON.stringify(row) + '\n');
    previous.push(row);
  }
  return { log, work };
}

/** Publish an already-written PID so another launcher never sees an empty lock. */
export function acquire(dir: string, probe = (pid: number) => process.kill(pid, 0)) {
  const path = join(dir, 'night.lock');
  const temp = `${path}.${crypto.randomUUID()}`;
  writeFileSync(temp, String(process.pid));
  try {
    try { linkSync(temp, path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const pid = Number(readFileSync(path, 'utf8'));
      if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid night lock');
      try { probe(pid); throw new Error(`A night is already running (PID ${pid})`); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e; }
      unlinkSync(path);
      linkSync(temp, path);
    }
    return () => unlinkSync(path);
  } finally { unlinkSync(temp); }
}
