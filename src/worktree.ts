import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, realpathSync, symlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export type Command = (cwd: string, program: string, args: string[], timeout?: number) => Promise<string>;
const command: Command = async (cwd, program, args, timeout = 180000) => {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GH_PROMPT_DISABLED: '1', NO_COLOR: '1', CI: 'true' };
  const task = exec(program, args, { cwd, env, timeout, shell: false, maxBuffer: 16 << 20 });
  task.child.stdin?.end();
  return (await task).stdout.trimEnd();
};
export type Gate = 'passed' | 'failed' | 'timeout' | 'skipped';

// The original checkout (including the shared dependencies) is read-only for repairs.
function fingerprint(dir: string) {
  const hash = createHash('sha256');
  function walk(path: string) {
    for (const name of readdirSync(path)) {
      if (name === '.git') continue;
      const file = join(path, name);
      const info = lstatSync(file);
      hash.update(JSON.stringify([file, info.size, info.mtimeMs, info.mode]));
      if (info.isDirectory()) walk(file);
    }
  }
  walk(dir);
  return hash.digest('hex');
}

export function worktree(root: string, id: string, run = command,
  source = resolve('../moonlight-snacks'), npmPath = process.env.npm_execpath) {
  const folder = resolve(root, 'target');
  const branch = `rough-night/${id}`;
  const git = (...args: string[]) => run(folder, 'git', args);
  const head = () => git('rev-parse', 'HEAD');
  const npm = (...args: string[]) => {
    if (!npmPath) throw new Error('Start via npm run night');
    return run(folder, process.execPath, [npmPath, ...args]);
  };
  async function checkTree() {
    if (realpathSync(await git('rev-parse', '--show-toplevel')) !== realpathSync(folder)
      || await git('branch', '--show-current') !== branch) throw new Error('Wrong worktree or branch');
  }
  async function tests() {
    await npm('run', 'build');
    for (const line of (await npm('test')).split('\n')) {
      const match = line.match(/^\W*tests\s+(\d+)\s*$/);
      if (!match) continue;
      const count = Number(match[1]);
      if (count) return count;
      break;
    }
    throw new Error('Missing test count');
  }
  async function publish(sha: string, deadline: number, failure?: (error: unknown) => void): Promise<Gate> {
    async function call(file: string, ...args: string[]) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('Gate deadline reached');
      const output = await run(folder, file, args, remaining);
      if (Date.now() >= deadline) throw new Error('Gate deadline reached');
      return output;
    }
    try {
      if (Date.now() >= deadline) return 'timeout';
      await call('git', 'push', 'origin', branch);
      const prs = await call('gh', 'pr', 'list', '--head', branch, '--base', 'main', '--state', 'open', '--json', 'number');
      if (!JSON.parse(prs).length) await call('gh', 'pr', 'create', '--head', branch, '--base', 'main',
        '--title', `Rough Night ${id}`, '--body', 'Automated repairs for human review.');
      while (Date.now() < deadline) {
        const data = await call('gh', 'api', `repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`);
        const check = JSON.parse(data).check_runs.find((c: { name: string; head_sha: string }) =>
          c.head_sha === sha && /SonarCloud Code Analysis/i.test(c.name));
        if (check?.status === 'completed') {
          if (check.conclusion === 'success') return 'passed';
          throw new Error(`SonarCloud: ${check.conclusion}`);
        }
        await sleep(Math.min(10000, deadline - Date.now()));
      }
      return 'timeout';
    } catch (error) {
      failure?.(error);
      return Date.now() >= deadline ? 'timeout' : 'failed';
    }
  }
  return {
    crewHead: () => run(resolve('.'), 'git', ['rev-parse', 'HEAD']),
    folder, head, tests, publish, checkTree, fingerprint: () => fingerprint(source),
    patch: (sha: string) => git('show', '--format=', '--no-ext-diff', sha),
    changes: (sha: string) => git('show', '--stat', '--format=', sha),
    async setup() {
      if (!existsSync(join(folder, '.git'))) {
        const ref = await run(source, 'git', ['branch', '--list', branch]);
        await run(source, 'git', ['worktree', 'add', ...(ref ? [folder, branch] : ['-b', branch, folder, 'main'])]);
      }
      await checkTree();
      const modules = join(folder, 'node_modules');
      if (!existsSync(modules)) symlinkSync(join(source, 'node_modules'), modules, 'junction');
      await npm('run', 'build');
      return head();
    },
    async restore(base: string) {
      await checkTree();
      await git('reset', '--hard', base);
      await git('clean', '-fdx', '-e', 'node_modules');
      await npm('run', 'build');
    },
    async committed(id: string) {
      await checkTree();
      const trailer = await git('log', '-1', '--format=%(trailers:key=Rough-Night-Case,valueonly)');
      return trailer === id ? head() : undefined;
    },
    async verify(id: string, base: string, minimum: number, original: string) {
      await checkTree();
      if (await head() !== base || fingerprint(source) !== original) throw new Error('Unexpected HEAD or outside change');
      if (await git('diff', '--name-only', base, '--', 'package.json', 'tsconfig.json', '.gitignore')) throw new Error('Changed test configuration');
      await git('add', '-A');
      const files = (await git('diff', '--cached', '--name-only', '--no-renames', '-z')).split('\0').filter(Boolean);
      if (!files.length) throw new Error('Empty patch');
      for (const file of files) {
        if (/(^|[\\/])node_modules([\\/]|$)/i.test(file)) throw new Error('Staged node_modules');
        const path = join(folder, file);
        if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Unexpected link');
        const rel = relative(realpathSync(folder), existsSync(path) ? realpathSync(path) : path);
        if (isAbsolute(rel) || rel.startsWith('..')) throw new Error('Outside worktree');
      }
      const staged = await git('write-tree');
      if (await tests() < minimum) throw new Error('Fewer tests');
      await checkTree();
      if (await head() !== base || await git('write-tree') !== staged || fingerprint(source) !== original || await git('status', '--porcelain', '--untracked-files=all').then(s => s.split('\n').some(line => line.length && line[1] !== ' '))) {
        throw new Error('Unexpected changes during tests');
      }
      await git('commit', '-m', `Repair case ${id}`, '-m', `Rough-Night-Case: ${id}`);
      return head();
    },
    pushRevert: () => git('push', 'origin', branch),
    async revert(sha: string) {
      await checkTree();
      if (await head() === sha) await git('revert', '--no-edit', sha);
      else if (!(await git('log', '-1', '--format=%B')).includes(`This reverts commit ${sha}`)) throw new Error('Unexpected HEAD');
      await npm('run', 'build');
      return head();
    },
  };
}
export type Tree = ReturnType<typeof worktree>;
