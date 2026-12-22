import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { agents, fresh, type Plan } from './agents.ts';
import { certificate } from './certificate.ts';
import { failureKey, load, result, runCase, type Result, type Services } from './crew.ts';
import { acquire, entries, journal, nightPath, why, type Entry } from './log.ts';
import { ask, repair, type Call } from './tirion.ts';
import { worktree, type Tree } from './worktree.ts';

async function issues() {
  const { SONAR_HOST_URL, SONAR_PROJECT_KEY, SONAR_TOKEN } = process.env;
  if (!SONAR_HOST_URL || !SONAR_PROJECT_KEY) return [];
  try {
    const url = new URL('api/issues/search', SONAR_HOST_URL.replace(/\/?$/, '/'));
    url.search = new URLSearchParams({ componentKeys: SONAR_PROJECT_KEY, resolved: 'false', ps: '100' }).toString();
    const response = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: 'error',
      headers: SONAR_TOKEN ? { Authorization: `Bearer ${SONAR_TOKEN}` } : {} });
    if (response.ok) return (await response.json()).issues;
  } catch { /* offline coverage */ }
  return [];
}

export function replay(rows: Entry[]) {
  const past: (Plan & { status: string })[] = [];
  const known = new Map<string, string>();
  let queue: Plan[] = [];
  let active = false;
  let followUp = false;
  let crashes = 0;
  let lastStart: number | undefined;
  for (const row of rows) {
    if (row.batch) queue = [...row.batch];
    if (row.step === 'case' && row.status === 'started') {
      active = true;
      lastStart = row.workMs;
    }
    if (!row.result) continue;
    const { customer, level, seed, reason, status } = row.result;
    past.push({ customer, level, seed, reason, status: status! });
    if (status === 'fixed' || status === 'fixed-unverified') known.clear();
    if (status === 'needs-human' && row.result.rule) {
      const key = failureKey(row.result, row.result.rule);
      if (!known.has(key)) known.set(key, row.result.id);
    }
    queue.shift();
    followUp = !!row.follow;
    if (row.follow) queue.unshift(row.follow);
    active = false;
    crashes = status === 'crashed' ? crashes + 1 : 0;
  }
  return { past, known, queue, active, crashes, followUp, lastStart };
}

async function recover(root: string, id: string, plan: Plan, tree: Tree): Promise<Result> {
  const path = join(root, id, 'state.json');
  const state = existsSync(path) ? load(path) : undefined;
  const failed: Result = { ...(state ? result(state) : plan), id, status: 'crashed' };
  if (state?.base && !state.revert && !state.status) {
    failed.commit ??= await tree.committed(id);
    if (failed.commit) failed.revert = await tree.revert(failed.commit);
    else await tree.restore(state.base);
  }
  return failed;
}

const customer = (p: Plan) => `${p.customer.replaceAll('-', ' ')}, level ${p.level}`;
export function progress(message: string) {
  console.log(`${new Date().toTimeString().slice(0, 5)} ${message.replace(/[\s\x00-\x1f]+/g, ' ').trim()}`);
}
export function resumeMessage(rows: Entry[]) {
  const { active, queue } = replay(rows);
  return `Resumed: ${active && queue.length ? customer(queue[0]) + ', ' : ''}at ${rows.at(-1)?.step}`;
}

type Clock = ReturnType<typeof journal>;
type NightServices = {
  wait?(ms: number): Promise<void>;
  team: ReturnType<typeof agents>; issues: typeof issues; run: Services['run']; repair: Services['repair'];
};
export async function loop(root: string, rows: Entry[], tree: Tree, clock: Clock,
  cursor: { id: string; step: string }, services?: NightServices) {
  const { log, work } = clock;
  const { budget, publish = false, pace = 60 } = rows[0];
  const trace = (call: Call) => log(cursor.id, cursor.step, 'tirion', { call });
  const team = services?.team ?? agents(prompt => ask(prompt, trace));
  const event = (step: string, status: string, reason?: string) => {
    cursor.step = step;
    log(cursor.id, step, status, { why: reason });
    if (reason) progress(`${step === 'gate' ? 'Quality gate:' : step} ${status}: ${reason}`);
    else if (status === 'crash-limit') progress('Stopping after five consecutive crashes');
    else if (status === 'started' && ['director', 'reporter', 'verify', 'confirm', 'shrink'].includes(step)) {
      progress(`${step}: started`);
    }
  };
  const rejected = (role: string) => (error: unknown) => event(role, 'unusable', why(error));
  for (;;) {
    const { past, known, queue, crashes, active, followUp, lastStart } = replay(rows);
    // The first fresh seed belongs to the repair, even if the budget expired during verification.
    if (!active && (crashes >= 5 || (!followUp && work() >= budget!))) break;
    if (!active && !followUp && lastStart !== undefined) {
      const remaining = Math.min(lastStart + pace * 1000, budget!) - work();
      if (remaining > 0) {
        await (services?.wait ?? sleep)(Math.min(Math.ceil(remaining), 2147483647));
        continue;
      }
    }
    if (!queue.length) {
      cursor.id = '-';
      event('director', 'started');
      const batch = await team.plan(past, await (services?.issues ?? issues)(), rejected('director'));
      log('-', 'director', 'planned', { batch });
      continue;
    }
    const id = cursor.id = String(past.length + 1);
    const plan = queue[0];
    if (!active) {
      event('case', 'started');
      progress(`${followUp ? 'Fresh seed: ' : ''}${customer(plan)} (seed ${plan.seed})`);
    }
    let outcome: Result;
    let crashReason: string | undefined;
    try {
      outcome = await runCase(root, id, plan, { tree, publish, known, event, progress,
        inspect: facts => team.inspect(facts, rejected('inspector')),
        run: services?.run, repair: services?.repair ?? ((prompt, cwd) => repair(prompt, cwd, trace)) });
    } catch (error) {
      crashReason = why(error);
      event(cursor.step, 'crashed', crashReason);
      outcome = await recover(root, id, plan, tree);
      if (publish && outcome.revert) await tree.pushRevert().catch(error => event('revert-push', 'failed', why(error)));
    }
    const follow = (!followUp || work() < budget!) && (outcome.status === 'fixed' || outcome.status === 'fixed-unverified')
      ? fresh(plan, [...past, ...queue], 'post-repair check') : undefined;
    log(id, 'case', outcome.status!, { result: outcome, follow, why: crashReason });
    progress(`${customer(plan)}: ${outcome.status}`);
  }
  cursor.id = '-';
  const { past, crashes } = replay(rows);
  if (crashes >= 5) event('night', 'crash-limit');
  const counts: Record<string, number> = { cases: past.length };
  for (const { status } of past) counts[status] = (counts[status] ?? 0) + 1;
  let report = rows.find(r => r.step === 'reporter' && r.status === 'done')?.report;
  if (!report) {
    event('reporter', 'started');
    report = await team.report(counts, rejected('reporter'));
    log('-', 'reporter', 'done', { report });
  }
  log('-', 'night', 'finished', { report, after: await tree.head() });
  certificate(root);
  progress(`Finished: ${report}`);
}

async function night(id: string, resume: boolean, hours: number, publish: boolean, pace: number) {
  const root = nightPath(id);
  const rows = entries(root);
  if (resume && (!rows.length || rows.at(-1)?.status === 'finished')) throw new Error('No unfinished night with that id');
  mkdirSync(root, { recursive: true });
  progress(`Night ${id}: ${root}`);
  if (resume) progress(resumeMessage(rows));
  const tree = worktree(root, id);
  const last = rows.at(-1);
  const clock = journal(root, rows);
  const cursor = { id: last?.case ?? '-', step: last?.step ?? 'setup' };
  const host = { node: process.version, crewCommit: await tree.crewHead(), omega: load('node_modules/@future-agi/omega-core/package.json').version };
  if (last) clock.log(cursor.id, cursor.step, 'resumed', { ...host, stoppedMs: Math.max(0, Date.now() - Date.parse(last.time)) });
  else clock.log('-', 'setup', 'started', { ...host, target: 'Moonlight Snacks', budget: hours * 3600000, publish, pace });
  const timer = setInterval(() => clock.log(cursor.id, cursor.step, 'heartbeat'), 60000);
  try {
    if (!rows.some(r => r.before)) clock.log('-', 'setup', 'ready', { before: await tree.setup() });
    else {
      await tree.checkTree();
      clock.log(cursor.id, cursor.step, 'head', { after: await tree.head() });
    }
    await loop(root, rows, tree, clock, cursor);
  } finally { clearInterval(timer); }
}

export function unfinished(dir: string) {
  return readdirSync(dir, { withFileTypes: true }).find(item => {
    if (!item.isDirectory()) return false;
    const last = entries(join(dir, item.name)).at(-1);
    return last && last.status !== 'finished';
  })?.name;
}
async function main() {
  const { values } = parseArgs({ options: {
    pace: { type: 'string', default: '60' }, hours: { type: 'string', default: '6.5' }, publish: { type: 'boolean' }, resume: { type: 'string' },
  } });
  const pace = Number(values.pace);
  if (!values.pace.trim() || !Number.isFinite(pace) || pace < 0) throw new Error('Expected nonnegative --pace');
  const hours = Number(values.hours);
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('Expected positive --hours');
  mkdirSync('runs', { recursive: true });
  const release = acquire('runs');
  try {
    const pending = unfinished('runs');
    if (pending && !values.resume) return console.log(`Unfinished night: npm run night -- --resume ${pending}`);
    const id = values.resume ?? new Date().toISOString().replace(/[:.]/g, '-');
    await night(id, !!values.resume, hours, !!values.publish, pace);
  } finally { release(); }
}
if (import.meta.main) await main();
