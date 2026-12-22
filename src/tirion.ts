import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { promisify } from 'node:util';

export type Call = { mode: string; session: string | null; durationMs: number; exitCode: number | string | null };
type Log = (call: Call) => void;
const execute = promisify(execFile);

type Launch = (exe: string, args: string[], options: {
  cwd: string; env: NodeJS.ProcessEnv; shell: false; timeout: number; maxBuffer: number;
}) => Promise<unknown> & { child: { stdin: Writable | null } };

export async function invoke(prompt: string, folder?: string, log: Log = console.info, run: Launch = execute) {
  const dir = await mkdtemp(join(tmpdir(), 'rough-night-'));
  const result = join(dir, 'result.json');
  const answer = join(dir, 'answer.txt');
  const mode = folder ? 'build' : 'ask';
  const seconds = folder ? 900 : 180;
  const cwd = folder ?? join(dir, 'empty');
  const start = Date.now();
  let exitCode: Call['exitCode'] = null;
  try {
    if (!folder) await mkdir(cwd);
    const exe = process.env.TIRION_PATH ?? join(process.env.LOCALAPPDATA!, 'Programs', 'tirion', 'tirion.exe');
    const args = ['--mode', mode, '--prompt', '-', '--timeout', String(seconds), '--result-file', result, '-o', answer];
    args.push('--no-subagents', '--no-memory-auto-save');
    if (folder) {
      args.push('--access', 'workspace', '--prompt-permission-mode', 'allow-and-record', '--deny-tool', 'shell');
      for (const tool of ['list_dir', 'read_slice', 'glob', 'grep', 'apply_patch', 'write_file']) args.push('--allow-tool', tool);
    } else args.push('--prompt-permission-mode', 'fail-on-ask', '--deny-tool', '*');
    const task = run(exe, args, { cwd, env: process.env, shell: false, timeout: seconds * 1000, maxBuffer: 8 << 20 });
    const stdin = task.child.stdin;
    let inputError: NodeJS.ErrnoException | undefined;
    stdin?.on('error', error => { inputError = error; });
    stdin?.end(prompt, 'utf8');
    // Prefer the child's exit code if it exited before reading the prompt.
    await task.catch(error => { exitCode = error.code ?? null; throw error; });
    if (inputError) {
      exitCode = inputError.code ?? null;
      throw inputError;
    }
    exitCode = 0;
    return (await readFile(answer, 'utf8')).trim();
  } finally {
    const session = await readFile(result, 'utf8').then(s => JSON.parse(s).session_id).catch(() => null);
    try { log({ mode, session: session ?? null, durationMs: Date.now() - start, exitCode }); }
    finally { await rm(dir, { recursive: true, force: true }); }
  }
}

export const ask = (prompt: string, log?: Log) => invoke(prompt, undefined, log);
export const repair = (prompt: string, folder: string, log?: Log) => invoke(prompt, folder, log);
