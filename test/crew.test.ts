import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agents, type Plan } from '../src/agents.ts';
import { load, runCase, save, type Services } from '../src/crew.ts';
import { invoke, type Call } from '../src/tirion.ts';
import { worktree, type Gate } from '../src/worktree.ts';
import { acquire, entries, journal, type Entry } from '../src/log.ts';
import { render } from '../src/certificate.ts';
import { loop, replay, unfinished } from '../src/night.ts';

const plan: Plan = { customer: 'tunnel-rider', level: 1, seed: 1, reason: 'test' };
function temp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'night-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function fixture(t: TestContext, gate: Gate = 'passed', red = false) {
  const root = temp(t);
  let commit: string | undefined;
  const calls = { commits: 0, restores: 0, reverts: 0, repairs: 0, events: [] as string[] };
  const io: Services = {
    publish: gate !== 'skipped',
    event(step, status) { if (status === 'started') calls.events.push(step); },
    async run(actions, dir) {
      writeFileSync(join(dir, 'clip.webm'), '');
      const empty = { messages: 0, orders: 0, totalStock: 1 };
      const bad = (!commit || red) && actions.some(a => a.type === 'add');
      return { before: empty, after: empty, responsive: !bad, log: [], statuses: [], consoleErrors: [], pageErrors: [] };
    },
    async inspect() { return { decision: 'bug', sentence: 'Broken.' }; },
    async repair() { calls.repairs++; },
    tree: {
      folder: root, async crewHead() { return 'crew'; }, async checkTree() {}, fingerprint: () => 'original', async changes() { return 'shop.ts'; }, async head() { return commit ?? 'base'; }, async tests() { return 3; },
      async setup() { return 'base'; }, async committed() { return commit; },
      async verify() { calls.commits++; return commit = 'abc'; },
      async restore(base) { assert.equal(base, 'base'); calls.restores++; },
      async pushRevert() { return ''; }, async publish() { return gate; }, async revert() { calls.reverts++; return 'def'; },
    },
  };
  return { io, calls, root, run: () => runCase(root, '1', plan, io) };
}

for (const gate of ['failed', 'timeout', 'passed', 'skipped'] as const) {
  test(`gate ${gate}`, async t => {
    const f = fixture(t, gate);
    const r = await f.run();
    assert.equal(r.status, gate === 'passed' ? 'fixed' : gate === 'skipped' ? 'fixed-unverified' : 'not-fixed');
    assert.equal(f.calls.reverts, Number(r.status === 'not-fixed'));
    assert.equal(r.steps?.length, 1);
    assert.ok(existsSync(join(f.root, r.clip!)));
  });
}
test('both retests run and red reverts', async t => {
  const f = fixture(t, 'passed', true);
  const r = await f.run();
  assert.deepEqual(r.retest, [false, false]);
  assert.equal(r.status, 'not-fixed');
  assert.equal(f.calls.reverts, 1);
});
test('two failed verifications restore base', async t => {
  const f = fixture(t);
  f.io.tree.verify = async () => { throw new Error('tests failed'); };
  assert.equal((await f.run()).status, 'needs-human');
  assert.equal(f.calls.repairs, 2);
  assert.equal(f.calls.restores, 2);
});

test('two editor errors restore the last good commit without verification', async t => {
  const f = fixture(t);
  const requests: string[][] = [];
  f.io.repair = async (prompt, folder) => {
    f.calls.repairs++;
    requests.push([prompt, folder]);
    throw new Error('editor failed');
  };
  assert.equal((await f.run()).status, 'needs-human');
  assert.equal(f.calls.repairs, 2);
  assert.equal(f.calls.restores, 2);
  assert.equal(f.calls.commits, 0);
  for (const [prompt, folder] of requests) {
    assert.equal(folder, f.root);
    assert.match(prompt, /regression test/);
    assert.match(prompt, /Add product 1 to the cart/);
  }
  assert.ok(!f.calls.events.includes('verify'));
});

for (const shortFails of [true, false]) {
  test(`one red retest is enough: short fails = ${shortFails}`, async t => {
    const f = fixture(t);
    const run = f.io.run!;
    f.io.run = async (actions, dir) => {
      const record = await run(actions, dir);
      if (f.calls.commits) record.responsive = (actions.length === 1) !== shortFails;
      return record;
    };
    const r = await f.run();
    assert.deepEqual(r.retest, [shortFails, !shortFails]);
    assert.equal(r.status, 'not-fixed');
    assert.equal(f.calls.reverts, 1);
  });
}

for (const step of ['shrink', 'repair', 'verify']) {
  test(`simulate a hard stop inside ${step} and resume from disk`, async t => {
    const f = fixture(t);
    const cp = join(f.root, '1', 'checkpoint.json');
    const state = join(f.root, '1', 'state.json');
    let interrupted: string | undefined;
    let resumed: string | undefined;
    let snapshot: unknown;
    let saved: unknown;
    function kill(): never {
      snapshot ??= load(cp);
      saved ??= load(state);
      throw new Error('interrupted');
    }
    const { run, repair } = f.io;
    const { verify } = f.io.tree;
    if (step === 'shrink') f.io.run = async (actions, dir) => {
      if (existsSync(state) && load(state).reduced?.tries >= 2) {
        interrupted = JSON.stringify(actions);
        kill();
      }
      return run!(actions, dir);
    };
    if (step === 'repair') f.io.repair = async () => kill();
    if (step === 'verify') f.io.tree.verify = async (...args) => { await verify(...args); return kill(); };
    // Discard all writes after the simulated kill, including Omega error handling.
    await f.run().catch(() => {});
    assert.ok(snapshot && saved);
    save(cp, snapshot);
    save(state, saved);
    f.io.repair = repair;
    f.io.run = async (actions, dir) => {
      resumed ??= JSON.stringify(actions);
      return run!(actions, dir);
    };
    f.io.tree.verify = verify;
    assert.equal((await f.run()).status, 'fixed');
    if (step === 'shrink') assert.equal(resumed, interrupted);
    for (const done of load(state).done.slice(0, load(state).done.indexOf(step))) {
      assert.equal(f.calls.events.filter(name => name === done).length, 1);
    }
    assert.equal(f.calls.commits, 1);
  });
}

test('headless calls pass data in files, clean up and log both success and failure', async t => {
  const folder = temp(t);
  const calls: Call[] = [];
  const log = (call: Call) => calls.push(call);
  const prompt = 'shop text & not a command';
  const exe = process.env.TIRION_PATH;
  process.env.TIRION_PATH = 'fake-tirion';
  t.after(() => {
    if (exe === undefined) delete process.env.TIRION_PATH;
    else process.env.TIRION_PATH = exe;
  });
  let file = '';
  assert.equal(await invoke(prompt, undefined, log, async (program, args, options) => {
    assert.equal(program, 'fake-tirion');
    assert.equal(options.shell, false);
    assert.deepEqual(readdirSync(options.cwd), []);
    assert.ok(!args.includes(prompt));
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    assert.equal(value('--mode'), 'ask');
    assert.equal(value('--prompt')[0], '@');
    file = value('--prompt').slice(1);
    assert.equal(readFileSync(file, 'utf8'), prompt);
    writeFileSync(value('--result-file'), JSON.stringify({ session_id: 'abc' }));
    writeFileSync(value('-o'), 'answer\n');
  }), 'answer');
  assert.ok(!existsSync(file));
  await assert.rejects(invoke(prompt, folder, log, async (_, args, options) => {
    assert.equal(options.cwd, folder);
    assert.equal(options.timeout, 900000);
    assert.equal(options.shell, false);
    assert.ok(!args.includes('--allow-network'));
    assert.ok(args.includes('build') && args.includes('workspace') && args.includes('allow-and-record'));
    throw Object.assign(new Error('editor unavailable'), { code: 1 });
  }), /editor unavailable/);
  assert.deepEqual(calls.map(c => [c.mode, c.session, c.exitCode]), [['ask', 'abc', 0], ['build', null, 1]]);
});

test('Omega agents validate answers and use fallbacks', async () => {
  let answer = 'bad';
  const crew = agents(async () => answer);
  const past = [{ ...plan, status: 'passed' }];
  const batch = await crew.plan(past, []);
  assert.equal(batch.length, 12);
  assert.equal(batch.at(-1)?.seed, 2);
  answer = JSON.stringify([plan]);
  assert.deepEqual(await crew.plan([], []), [plan]);
  for (const invalid of [[plan, plan], [{ ...plan, seed: -1 }], [{ ...plan, level: 4 }], [{ ...plan, customer: 'other' }]]) {
    answer = JSON.stringify(invalid);
    assert.deepEqual(await crew.plan(past, []), batch);
  }
  answer = '99 passed';
  assert.equal(await crew.report({ passed: 3 }), 'passed: 3.');
  answer = '3 passed';
  assert.equal(await crew.report({ passed: 3 }), answer);
  assert.equal((await crew.inspect({})).decision, 'needs-human');
});

test('fake git and gh: reuse night PR, poll only the exact SHA and match trailer', async t => {
  const calls: string[] = [];
  let created = false;
  const root = temp(t);
  mkdirSync(join(root, 'target'));
  const tree = worktree(root, 'fake', async (cwd, program, args) => {
    calls.push([program, ...args].join(' '));
    if (program === 'git') {
      if (args[0] === 'branch') return 'rough-night/fake';
      if (args[1] === '--show-toplevel') return cwd;
      if (args[0] === 'log') return '1';
      if (args[0] === 'rev-parse') return 'abc';
      return '';
    }
    if (args[1] === 'list') return created ? '[{"number":1}]' : '[]';
    if (args[1] === 'create') { created = true; return ''; }
    const check = { name: 'SonarCloud Code Analysis (main)', status: 'completed' };
    return JSON.stringify({ check_runs: [{ ...check, head_sha: 'old', conclusion: 'success' },
      { ...check, head_sha: 'abc', conclusion: 'failure' }] });
  });
  assert.equal(await tree.committed('1'), 'abc');
  assert.equal(await tree.committed('2'), undefined);
  for (let i = 0; i < 2; i++) assert.equal(await tree.publish('abc', Date.now() + 10000), 'failed');
  assert.equal(await tree.publish('abc', Date.now() - 1), 'timeout');
  assert.equal(calls.filter(s => s.startsWith('gh pr create')).length, 1);
  assert.ok(calls.some(s => s.includes('/commits/abc/check-runs')));
});

test('verification rejects fewer tests, outside edits and a changed index before committing', async t => {
  const root = temp(t);
  const source = join(root, 'original');
  mkdirSync(source);
  mkdirSync(join(root, 'target'));
  let count = 2;
  let changed = false;
  let index = 0;
  let commits = 0;
  const tree = worktree(root, 'fake', async (cwd, program, args) => {
    if (program === process.execPath) return args[1] === 'test' ? `ℹ tests ${count}\nℹ pass ${count}` : '';
    if (args[0] === 'branch') return 'rough-night/fake';
    if (args[1] === '--show-toplevel') return cwd;
    if (args[0] === 'rev-parse') return commits ? 'abc' : 'base';
    if (args[0] === 'write-tree') return String(changed ? index++ : index);
    if (args.includes('--cached')) return 'shop.ts\0';
    if (args[0] === 'commit') {
      assert.equal(args.at(-1), 'Rough-Night-Case: 1');
      commits++;
    }
    return '';
  }, source, 'npm-cli.js');
  const original = tree.fingerprint();
  const verify = () => tree.verify('1', 'base', 3, original);
  await assert.rejects(verify(), /Fewer tests/);
  count = 3;
  changed = true;
  await assert.rejects(verify(), /during tests/);
  changed = false;
  writeFileSync(join(source, 'unexpected'), 'outside');
  await assert.rejects(verify(), /outside change/);
  assert.equal(commits, 0);
  rmSync(join(source, 'unexpected'));
  assert.equal(await verify(), 'abc');
  assert.equal(commits, 1);
});

test('certificate escapes logged text and handles an empty night', () => {
  assert.match(render([]), /No failures found/);
  const attack = '<script>"&';
  const html = render([{ time: attack, workMs: 1000, case: '1', step: 'case', status: 'finished', report: attack,
    result: { ...plan, id: '1', status: 'needs-human', steps: [attack], clip: 'javascript:alert(1)',
      verdict: { pass: false, failures: [] }, retest: [true, true] } }]);
  assert.doesNotMatch(html, /<script>|javascript:|No failures found/);
  assert.match(html, /&lt;script&gt;&quot;&amp;/);
  assert.match(html, /FAIL \(1\)/);
  assert.match(html, /PASS \(2\)/);
});

test('lock excludes a second start, then permits a new owner', t => {
  const dir = temp(t);
  const release = acquire(dir);
  assert.throws(() => acquire(dir), /already running/);
  release();
  acquire(dir)();
});

test('only a dead owner permits takeover', t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'night.lock'), '123');
  const probe = (code: string) => (pid: number): never => {
    assert.equal(pid, 123);
    throw Object.assign(new Error(code), { code });
  };
  assert.throws(() => acquire(dir, probe('EPERM')), /EPERM/);
  const release = acquire(dir, probe('ESRCH'));
  assert.throws(() => acquire(dir), /already running/);
  release();
});

test('a pass discards the recording and skips all intervention', async t => {
  const f = fixture(t);
  const run = f.io.run!;
  let clip = '';
  f.io.run = async (actions, dir) => {
    clip = join(dir, 'clip.webm');
    return { ...await run(actions, dir), responsive: true };
  };
  assert.equal((await f.run()).status, 'passed');
  assert.ok(clip && !existsSync(clip));
  assert.deepEqual(f.calls.events, ['torture', 'judge', 'record']);
});

test('journal recovers an active case then schedules a fresh seed first', t => {
  const parent = temp(t);
  const root = mkdtempSync(join(parent, 'unfinished-'));
  const { log } = journal(root, []);
  log('-', 'director', 'planned', { batch: [plan, { ...plan, seed: 3 }] });
  log('1', 'case', 'started');
  assert.ok(unfinished(parent));
  assert.ok(replay(entries(root)).active);
  log('1', 'case', 'fixed', { result: { ...plan, status: 'fixed', id: '1' }, follow: { ...plan, seed: 2 } });
  assert.deepEqual(replay(entries(root)).queue.map(p => p.seed), [2, 3]);
  log('-', 'night', 'finished');
  assert.equal(unfinished(parent), undefined);
});

function fakeNight(t: TestContext, budget: number) {
  const f = fixture(t, 'skipped');
  const rows: Entry[] = [];
  const clock = journal(f.root, rows);
  clock.log('-', 'setup', 'started', { budget });
  const team = agents(async () => { throw new Error('offline'); });
  team.inspect = f.io.inspect;
  const services = { team, issues: async () => [], run: f.io.run!, repair: f.io.repair };
  const start = () => loop(f.root, rows, f.io.tree, clock, { id: '-', step: 'setup' }, services);
  return { ...f, rows, clock, services, start };
}

test('expired night finishes the active repair and its fresh seed, then writes a log-only certificate', async t => {
  const f = fakeNight(t, 0);
  f.clock.log('-', 'director', 'planned', { batch: [plan, { ...plan, seed: 2 }] });
  f.clock.log('1', 'case', 'started');
  await f.start();
  const rows = entries(f.root);
  assert.deepEqual(replay(rows).past.map(p => [p.seed, p.status]), [[1, 'fixed-unverified'], [3, 'passed']]);
  assert.equal(readFileSync(join(f.root, 'certificate.html'), 'utf8'), render(rows));
  assert.equal(rows.at(-1)?.after, 'abc');
});

test('one batch, five consecutive crashes, one report even if final HEAD lookup is interrupted', async t => {
  const f = fakeNight(t, 60000);
  f.services.run = async () => { throw new Error('browser unavailable'); };
  f.io.tree.head = async () => { throw new Error('interrupted'); };
  await assert.rejects(f.start(), /interrupted/);
  f.io.tree.head = async () => 'base';
  await f.start();
  const rows = entries(f.root);
  assert.equal(replay(rows).crashes, 5);
  for (const step of ['director', 'reporter']) {
    assert.equal(rows.filter(r => r.step === step && r.status === 'started').length, 1);
  }
  assert.equal(rows.at(-1)?.status, 'finished');
  assert.match(rows.at(-1)?.report ?? '', /crashed: 5/);
});
