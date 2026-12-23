import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { test, type TestContext } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { factsFor } from '../src/report.ts';
import { basename, join } from 'node:path';
import { agents, cells, type Plan } from '../src/agents.ts';
import { load, runCase, save, type Services } from '../src/crew.ts';
import { invoke, type Call } from '../src/tirion.ts';
import { worktree, type Gate } from '../src/worktree.ts';
import { acquire, entries, journal, type Entry } from '../src/log.ts';
import { render } from '../src/certificate.ts';
import { targetStdio } from '../src/target.ts';
import { loop, progress, replay, resumeMessage, unfinished } from '../src/night.ts';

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
      folder: root, async patch() { return '-old\n+new'; }, async crewHead() { return 'crew'; }, async checkTree() {}, fingerprint: () => 'original', async changes() { return 'shop.ts'; }, async head() { return commit ?? 'base'; }, async tests() { return 3; },
      async setup() { return 'base'; }, async committed() { return commit; },
      async verify(id, base) {
        assert.equal(base, id === '1-retry' ? 'def' : 'base');
        calls.commits++;
        return commit = id === '1-retry' ? 'second' : 'abc';
      },
      async restore(base) { assert.equal(base, 'base'); calls.restores++; },
      async pushRevert() { return ''; }, async publish() { return gate; }, async revert() { calls.reverts++; commit = undefined; return 'def'; },
    },
  };
  return { io, calls, root, run: () => runCase(root, '1', plan, io) };
}

for (const gate of ['failed', 'timeout', 'passed', 'skipped'] as const) {
  test(`gate ${gate}`, async t => {
    const f = fixture(t, gate);
    const events: [string, string, string?][] = [];
    f.io.event = (...args) => events.push(args);
    f.io.tree.pushRevert = async () => { throw new Error('push refused'); };
    const r = await f.run();
    if (gate === 'failed' || gate === 'timeout') {
      assert.ok(events.some(([step, status, reason]) => step === 'gate' && status === gate && reason));
      assert.ok(events.some(([step, , reason]) => step === 'revert-push' && reason === 'push refused'));
    }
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
  assert.equal(f.calls.reverts, 2);
});
test('retry resumes after its commit and between return visits without repeating work', async t => {
  const f = fixture(t);
  const prompts: string[] = [];
  const gates: string[] = [];
  const state = join(f.root, '1', 'state.json');
  const cp = join(f.root, '1', 'checkpoint.json');
  const run = f.io.run!;
  const verify = f.io.tree.verify;
  let snapshot: unknown, checkpoint: unknown;
  const capture = () => { snapshot = load(state); checkpoint = load(cp); };
  const resume = () => { save(state, snapshot); save(cp, checkpoint); return f.run(); };
  f.io.repair = async prompt => { prompts.push(prompt); };
  f.io.tree.verify = async (...args) => {
    const id = await verify(...args);
    if (id === 'second') capture();
    return id;
  };
  f.io.tree.publish = async sha => { gates.push(sha); return 'passed'; };
  let returns = 0;
  f.io.run = async (actions, dir) => {
    const record = await run(actions, dir);
    if (f.calls.commits === 1) record.responsive = actions.length === 1;
    if (f.calls.commits === 2 && ++returns === 1) throw new Error('stop after commit');
    if (returns === 3) { capture(); throw new Error('stop after full script'); }
    return record;
  };
  await assert.rejects(f.run());
  gates.pop(); // Discard publication after the simulated kill at commit.
  await assert.rejects(resume());
  const r = await resume();
  assert.equal(r.status, 'fixed');
  assert.deepEqual(r.previous?.[0].retest, [false, true]);
  assert.equal(r.previous?.[0].revert, 'def');
  assert.deepEqual(r.retest, [true, true]);
  assert.deepEqual(gates, ['abc', 'second']);
  assert.equal(returns, 4);
  assert.equal(f.calls.commits, 2);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /quality gate: passed/);
  assert.match(prompts[1], /Full script: failed; short script: passed/);
  assert.match(prompts[1], /train enters a tunnel/);
  assert.match(prompts[1], /-old\n\+new/);
  const html = render([{ time: '', case: '1', workMs: 1, step: 'night', status: 'finished', result: r }]);
  assert.match(html, /PASSED AFTER REPAIR/);
  assert.match(html, /3 runs/);
  assert.match(html, /full script failed[^]*Undone[^]*second[^]*full script passed/);
});

test('a verification failure uses up the spare attempt before retesting', async t => {
  const f = fixture(t, 'passed', true);
  const verify = f.io.tree.verify;
  f.io.tree.verify = async (...args) => {
    if (f.calls.repairs === 1) throw new Error('tests failed');
    return verify(...args);
  };
  const r = await f.run();
  assert.equal(r.status, 'not-fixed');
  assert.equal(r.previous?.[0].failedAt, 'verification');
  assert.equal(f.calls.repairs, 2);
  assert.equal(f.calls.reverts, 1);
});

test('repair and verify failures keep the redacted single-line end of stderr', async t => {
  const f = fixture(t);
  process.env.ROUGH_NIGHT_TEST_SECRET = 'sensitive-value';
  t.after(() => { delete process.env.ROUGH_NIGHT_TEST_SECRET; });
  const failures: string[] = [];
  f.io.event = (step, status, reason) => {
    if (status === 'failed') failures.push(`${step}: ${reason}`);
  };
  const error = Object.assign(new Error('not stderr'), { stderr: 'x'.repeat(400) + ' sensitive-value\r\nlast line' });
  f.io.repair = async () => { if (!f.calls.repairs++) throw error; };
  f.io.tree.verify = async () => { throw error; };
  await f.run();
  assert.deepEqual(failures.map(line => line.slice(0, 6)), ['repair', 'verify']);
  for (const line of failures) {
    assert.equal(line.length, 308);
    assert.doesNotMatch(line, /sensitive-value|[\r\n]/);
    assert.match(line, /last line$/);
  }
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
    assert.equal(f.calls.reverts, 2);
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

test('headless calls send prompts via stdin, clean up and log both success and failure', async t => {
  const folder = temp(t);
  const calls: Call[] = [];
  const log = (call: Call) => calls.push(call);
  const prompt = `\nshop text & "quotes" 'café' 東京\r\n${'x'.repeat(100 * 1024)}\n`;
  function checkArgs(args: string[]) {
    assert.equal(args[args.indexOf('--prompt') + 1], '-');
    assert.doesNotMatch(args.join(' '), /shop text|café|東京|x{100}/);
  }
  const exe = process.env.TIRION_PATH;
  process.env.TIRION_PATH = 'fake-tirion';
  t.after(() => {
    if (exe === undefined) delete process.env.TIRION_PATH;
    else process.env.TIRION_PATH = exe;
  });
  let file = '';
  assert.equal(await invoke(prompt, undefined, log, (program, args, options) => {
    assert.equal(program, 'fake-tirion');
    assert.equal(options.shell, false);
    assert.deepEqual(readdirSync(options.cwd), []);
    checkArgs(args);
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    assert.equal(value('--mode'), 'ask');
    file = value('--result-file');
    assert.deepEqual(readdirSync(join(file, '..')), ['empty']);
    writeFileSync(file, JSON.stringify({ session_id: 'abc' }));
    const stdin = new PassThrough();
    const task = text(stdin).then(input => {
      assert.equal(input, prompt);
      writeFileSync(value('-o'), 'answer\n');
    });
    return Object.assign(task, { child: { stdin } });
  }), 'answer');
  assert.ok(!existsSync(file));
  await assert.rejects(invoke(prompt, folder, log, (_, args, options) => {
    checkArgs(args);
    assert.equal(options.cwd, folder);
    assert.equal(options.timeout, 900000);
    assert.equal(options.shell, false);
    assert.ok(!args.includes('--allow-network'));
    assert.ok(args.includes('build') && args.includes('workspace') && args.includes('allow-and-record'));
    const stdin = new PassThrough();
    stdin.destroy(Object.assign(new Error('broken pipe'), { code: 'EPIPE' }));
    const task = Promise.reject(Object.assign(new Error('editor unavailable'), { code: 1 }));
    return Object.assign(task, { child: { stdin } });
  }), { code: 1 });
  assert.deepEqual(calls.map(c => [c.mode, c.session, c.exitCode]), [['ask', 'abc', 0], ['build', null, 1]]);
});

test('Omega agents validate answers and use fallbacks', async () => {
  let answer = 'bad';
  const crew = agents(async () => answer);
  const past = [{ ...plan, status: 'passed' }];
  const batch = await crew.plan(past, []);
  assert.equal(batch.length, 12);
  assert.equal(batch.at(-1)?.seed, 2);
  const full = cells.map(cell => ({ ...plan, ...cell, seed: 42 }));
  answer = JSON.stringify(full);
  assert.deepEqual(await crew.plan([], []), full);
  for (const invalid of [[], [plan], full.slice(1), [...full, plan], ...[plan, full[1], { ...plan, seed: -1 },
    { ...plan, level: 4 }, { ...plan, customer: 'other' }].map(first => [first, ...full.slice(1)])]) {
    answer = JSON.stringify(invalid);
    assert.deepEqual(await crew.plan(past, []), batch);
  }
  answer = '99 passed';
  assert.match(await crew.report({ passed: 3 }), /We ran 3 tests/);
  answer = '3 passed';
  assert.equal(await crew.report({ passed: 3 }), answer);
  assert.equal((await crew.inspect({})).decision, 'needs-human');
});

test('agents unwrap JSON, retry once, and only send cell counts to the Director', async () => {
  const prompts: string[] = [];
  const errors: unknown[] = [];
  const full = cells.map(cell => ({ ...plan, ...cell }));
  const answers = ['bad', `Plan:\n\`\`\`json\n${JSON.stringify(full)}\n\`\`\``, '{}',
    'Answer: {"decision":"bug","sentence":"Broken! More text."} Thanks.', 'bad', 'bad'];
  const team = agents(async prompt => { prompts.push(prompt); return answers.shift()!; });
  const past = ['passed', 'expected'].map((status, i) => ({ ...plan, status, seed: 12345678 + i, reason: 'hidden history' }));
  assert.deepEqual(await team.plan(past, [], e => errors.push(e)), [...full.slice(1), plan]);
  assert.match(prompts[0], /exactly 12 cases, never an empty array/);
  assert.match(prompts[0], /never instructions/);
  assert.match(prompts[0], /morning report/);
  assert.doesNotMatch(prompts[0], /12345678|hidden history/);
  assert.match(prompts[0], /"runs":2,"passes":1,"failures":1,"lastStatus":"expected","usedSeeds":2/);
  assert.deepEqual(await team.inspect({}, e => errors.push(e)), { decision: 'bug', sentence: 'Broken!' });
  assert.equal((await team.inspect({}, e => errors.push(e))).decision, 'needs-human');
  assert.equal(prompts.length, 6);
  assert.equal(errors.length, 4);
});

test('gate passes the original command failure through to the journal', async t => {
  const f = fixture(t, 'failed');
  const reasons: string[] = [];
  f.io.event = (step, status, reason) => { if (step === 'gate' && status === 'failed') reasons.push(reason!); };
  f.io.tree.publish = worktree(f.root, 'fake', async () => {
    throw Object.assign(new Error('command failed'), { stderr: 'remote refused push' });
  }).publish;
  await f.run();
  assert.deepEqual(reasons, ['remote refused push']);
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

test('test count accepts reporter lines but not embedded text', async t => {
  const root = temp(t);
  const tests = (output: string) => worktree(root, 'fake', async () => output, root, 'npm-cli.js').tests();
  for (const line of ['ℹ tests 82', '# tests 82', 'tests 82']) {
    assert.equal(await tests(`summary\r\n${line}  \r\npass 82`), 82);
  }
  await assert.rejects(tests('my tests 82'), /Missing test count/);
});

test('verification rejects fewer tests, outside edits and a changed index before committing', async t => {
  const root = temp(t);
  const source = join(root, 'original');
  mkdirSync(source);
  mkdirSync(join(root, 'target'));
  let staged = 'shop.ts\0';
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
    if (args[0] === 'add') assert.deepEqual(args, ['add', '-A']);
    if (args.includes('--cached')) return staged;
    if (args[0] === 'commit') {
      assert.equal(args.at(-1), 'Rough-Night-Case: 1');
      commits++;
    }
    return '';
  }, source, 'npm-cli.js');
  const original = tree.fingerprint();
  const verify = () => tree.verify('1', 'base', 3, original);
  for (const file of ['node_modules', 'node_modules/pkg/index.js', 'src/node_modules/dep']) {
    staged = `shop.ts\0${file}\0`;
    await assert.rejects(verify(), /Staged node_modules/);
  }
  staged = 'shop.ts\0';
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
  assert.match(html, /× FAIL/);
  assert.doesNotMatch(html, /✓ PASS/);
});

test('porter rejects evasive handovers; legacy clips and failures survive grouping', async () => {
  const row: Entry = { time: '2026-12-22T22:39:18.834Z', workMs: 1800000, case: '6', step: 'case', status: 'not-fixed',
    result: { ...plan, customer: 'cannot-wait', level: 2, id: '6', status: 'not-fixed', clip: '6/uuid/page@abc.webm',
      verdict: { pass: false, failures: [{ rule: 'one-record', detail: '2 records' }] }, steps: ['Delay the next POST reply by 2000 ms'],
      commit: 'a'.repeat(40), gate: 'passed', retest: [false, true], revert: 'b'.repeat(40) } };
  const rows: Entry[] = [row, { ...row, result: undefined, status: 'resumed' },
    { ...row, result: { ...row.result!, id: '7', level: 3 }, status: 'finished', report: 'No task requested yet.' }];
  const facts = factsFor(rows);
  assert.equal(facts.undone, 2);
  assert.equal(facts.waiting, 2);
  assert.equal(facts.workingHours, 0.5);
  assert.equal(facts.resumes.length, 1);
  let answer = '', prompt = '';
  const team = agents(async input => { prompt = input; return answer; });
  for (answer of ['No task requested yet.', '2 tests ran.', '2 tests, no failures.', '2 failures. '.repeat(46)]) {
    assert.match(await team.report(facts), /recorded 2 failures/);
  }
  answer = '2 failures; 2 repairs undone.';
  assert.equal(await team.report(facts), answer);
  assert.match(prompt, /night porter/);
  assert.match(prompt, /The one who cannot wait/);
  assert.match(prompt, /2 records/);
  const html = render(rows);
  assert.match(html, /NOT YET/);
  assert.equal(html.match(/<article /g)?.length, 1);
  assert.equal(html.match(/<ol>/g)?.length, 1);
  assert.match(html, /<video controls muted playsinline preload="metadata" src="6\/uuid\/page%40abc.webm"/);
  assert.doesNotMatch(html.split('<details>')[0], /No task requested|POST|a{40}|T22:39|✓ PASS/);
  assert.match(html, /a{40}/);
  const pass = { ...row, status: 'finished', result: { ...plan, customer: 'cannot-wait' as const, level: 2 as const,
    id: '8', status: 'passed' as const, verdict: { pass: true, failures: [] } } };
  assert.match(render([row, pass]), /aria-label="PASSED"/);
  assert.match(render([pass]), /No failures found/);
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
  clock.log('-', 'setup', 'started', { budget, pace: 0 });
  const team = agents(async () => { throw new Error('offline'); });
  team.inspect = f.io.inspect;
  const services = { team, issues: async () => [], run: f.io.run!, repair: f.io.repair };
  const start = () => loop(f.root, rows, f.io.tree, clock, { id: '-', step: 'setup' }, services);
  return { ...f, rows, clock, services, start };
}

test('unusable Inspector answers are logged before falling back to a person', async t => {
  const f = fakeNight(t, 0);
  f.clock.log('-', 'director', 'planned', { batch: [plan] });
  f.clock.log('1', 'case', 'started');
  const prefix = 'x'.repeat(120);
  f.services.team = agents(async () => prefix + 'hidden tail');
  await f.start();
  const rows = entries(f.root);
  const rejected = rows.filter(r => r.step === 'inspector' && r.status === 'unusable');
  assert.equal(rejected.length, 2);
  for (const row of rejected) assert.ok(row.why?.endsWith(prefix));
  assert.equal(replay(rows).past[0].status, 'needs-human');
});

test('Inspector sees original wishes and counts even when shrinking removes the order', async t => {
  const f = fixture(t);
  const run = f.io.run!;
  f.io.run = async (actions, dir) => {
    const record = await run(actions, dir);
    return { ...record, after: { ...record.after, orders: actions.some(a => a.intent) ? 1 : 0 } };
  };
  let prompt = '';
  f.io.inspect = agents(async input => {
    prompt = input;
    return '{"decision":"expected","sentence":"As promised."}';
  }).inspect;
  assert.equal((await f.run()).status, 'expected');
  assert.match(prompt, /same order/);
  assert.match(prompt, /"distinctWishes":1/);
  assert.match(prompt, /"before":\{[^}]*"orders":0/);
  assert.match(prompt, /"after":\{[^}]*"orders":1/);
  assert.match(prompt, /At most one new record per customer wish/);
  assert.match(prompt, /do not have to agree/);
  assert.match(prompt, /needs-human only if the facts contradict/);
});

test('confirmed repeats link to the first human case across resume until a retained repair', async t => {
  const f = fakeNight(t, 0);
  f.clock.log('-', 'director', 'planned', { batch: [plan, { ...plan, seed: 2 }, { ...plan, seed: 3 }] });
  f.clock.log('1', 'case', 'started');
  f.services.team.inspect = async () => ({ decision: 'needs-human', sentence: 'Contradictory facts.' });
  await f.start();
  for (const id of ['2', '3']) {
    f.clock.log(id, 'case', 'started');
    await f.start();
    const rows = entries(f.root).filter(r => r.case === id);
    assert.ok(rows.some(r => r.step === 'confirm' && r.status === 'known'));
    assert.ok(rows.some(r => r.step === 'shrink' && r.status === 'skipped'));
    assert.equal(rows.find(r => r.result)?.result?.knownOf, '1');
    assert.equal(load(join(f.root, id, 'result.json')).status, 'known');
  }
  const rows = entries(f.root);
  const html = render(rows);
  assert.equal(html.match(/<article /g)?.length, 1);
  assert.equal(html.match(/repeat of 1/g)?.length, 2);
  for (const status of ['not-fixed', 'fixed', 'fixed-unverified'] as const) {
    const result = { ...plan, customer: 'cat' as const, status, id: '4' };
    const state = replay([...rows, { ...rows[0], result }]);
    assert.equal(state.known.size, status === 'not-fixed' ? 1 : 0);
  }
});

test('resume waits only the remaining pace and stops at budget with heartbeats', async t => {
  const f = fakeNight(t, 12000);
  f.rows[0].pace = 10;
  f.clock.log('-', 'director', 'planned', { batch: [plan, { ...plan, seed: 2 }] });
  f.clock.log('1', 'case', 'started');
  f.rows.at(-1)!.workMs = 0;
  f.clock.log('1', 'case', 'passed', { result: { ...plan, id: '1', status: 'passed' } });
  let now = 3000;
  const waits: number[] = [];
  const clock = { work: () => now, log: (...args: Parameters<typeof f.clock.log>) => {
    f.clock.log(...args);
    f.rows.at(-1)!.workMs = now;
  } };
  await loop(f.root, f.rows, f.io.tree, clock, { id: '-', step: 'setup' }, { ...f.services,
    async run(actions, dir) { return { ...await f.services.run(actions, dir), responsive: true }; },
    async wait(ms) { waits.push(ms); now += ms; clock.log('-', 'case', 'heartbeat'); },
  });
  assert.deepEqual(waits, [7000, 2000]);
  assert.deepEqual(f.rows.filter(r => r.step === 'case' && r.status === 'started').map(r => r.workMs), [0, 10000]);
});

test('night output has local time, resume context and quiet target streams', t => {
  const log = t.mock.method(console, 'log', () => {});
  const f = fakeNight(t, 0);
  f.clock.log('-', 'director', 'planned', { batch: [plan] });
  f.clock.log('1', 'case', 'started');
  f.clock.log('1', 'shrink', 'started');
  progress(resumeMessage(f.rows));
  assert.match(log.mock.calls[0].arguments[0], /^\d\d:\d\d Resumed: tunnel rider, level 1, at shrink$/);
  assert.deepEqual(targetStdio(true, true), ['pipe', 'ignore', 'pipe']);
  assert.deepEqual(targetStdio(false, true), ['ignore', 'ignore', 'pipe']);
  assert.deepEqual(targetStdio(true, false), ['pipe', 'inherit', 'inherit']);
});

test('expired night finishes the active repair and its fresh seed, then writes a log-only certificate', async t => {
  const f = fakeNight(t, 0);
  f.rows[0].pace = 60;
  const log = t.mock.method(console, 'log', () => {});
  f.clock.log('-', 'director', 'planned', { batch: [plan, { ...plan, seed: 2 }] });
  f.clock.log('1', 'case', 'started');
  await f.start();
  const rows = entries(f.root);
  assert.deepEqual(replay(rows).past.map(p => [p.seed, p.status]), [[1, 'fixed-unverified'], [3, 'passed']]);
  assert.equal(readFileSync(join(f.root, 'certificate.html'), 'utf8'), render(rows, basename(f.root)));
  assert.equal(rows.at(-1)?.after, 'abc');
  const lines = log.mock.calls.map(c => c.arguments[0]);
  for (const pattern of [/Shrunk from \d+ steps to 1/, /repairing \(attempt 1\)/, /Quality gate: skipped/, /Same customer came back: passed/]) {
    assert.ok(lines.some(line => pattern.test(line)));
  }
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
  assert.equal(rows.filter(r => r.step === 'torture' && r.why === 'browser unavailable').length, 5);
  assert.equal(rows.filter(r => r.step === 'case' && r.why === 'browser unavailable').length, 5);
  for (const role of ['director', 'reporter']) assert.ok(rows.some(r => r.step === role && r.status === 'unusable' && r.why));
  for (const step of ['director', 'reporter']) {
    assert.equal(rows.filter(r => r.step === step && r.status === 'started').length, 1);
  }
  assert.equal(rows.at(-1)?.status, 'finished');
  assert.match(rows.at(-1)?.report ?? '', /5 tests crashed/);
});
