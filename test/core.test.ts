import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Route } from 'playwright';
import { customers, type Action } from '../src/customers.ts';
import { judge, type Rule } from '../src/criteria.ts';
import { forwardPost, runActions, type RunRecord } from '../src/runner.ts';
import { confirm, shrink, type Run } from '../src/shrink.ts';
import { localURL, moonlightSnacks } from '../src/target.ts';

const empty = { orders: 0, messages: 0, totalStock: 100 };
function record(changes: Partial<RunRecord> = {}): RunRecord {
  return { before: empty, after: { ...empty, orders: 1 }, statuses: [201, 404],
    consoleErrors: ['Network request failed'], pageErrors: [], responsive: true, log: [], ...changes };
}

for (const [name, make] of Object.entries(customers)) {
  test(`${name} is reproducible and serializable at every level`, () => {
    for (const level of [1, 2, 3] as const) {
      const actions = make(42, level);
      assert.deepEqual(JSON.parse(JSON.stringify(actions)), make(42, level));
      assert.notDeepEqual(actions, make(43, level));
      assert.equal(actions[0].type, 'goto');
      assert.ok(actions.some(a => a.type === 'add'));
    }
  });
}

test('levels control loss, round trips, burst timing and safe keystrokes', () => {
  for (const level of [1, 2, 3] as const) {
    const tunnel = customers['tunnel-rider'](1, level);
    assert.equal(tunnel.filter(a => a.type === 'loseReply').length, level);
    assert.equal(tunnel.filter(a => a.intent).length, level + 1);
    const late = customers['cannot-wait'](1, level).filter(a => a.type === 'delayReply');
    assert.deepEqual(late.map(a => a.ms), [[500], [2000], [5000, 5000, 5000]][level - 1]);
    const rapid = customers['rapid-clicker'](1, level);
    const burst = rapid.at(-1);
    assert.ok(burst?.type === 'burst');
    assert.deepEqual([burst.count, burst.ms], level === 1 ? [2, 300] : [10, 1000]);
    assert.equal(rapid.some(a => a.type === 'delayReply' && a.ms === 2000), level === 3);
    const keys = customers.cat(1, level).filter(a => a.type === 'key').map(a => a.key);
    assert.equal(keys.length, [50, 500, 2000][level - 1]);
    assert.ok(keys.every(k => /^([a-z]|Tab|Enter)$/.test(k)));
    assert.equal(keys.includes('Tab') && keys.includes('Enter'), level === 3);
  }
});

const scripts = customers['tunnel-rider'](1, 1);
const violations: Record<Rule, Partial<RunRecord>> = {
  'page-error': { pageErrors: ['crash'] }, 'server-error': { statuses: [499, 500, 599, 600] },
  'one-record': { after: { ...empty, orders: 2 } }, unresponsive: { responsive: false },
};
for (const [rule, change] of Object.entries(violations)) {
  test(`${rule} passes a clean run and reports its own failure`, () => {
    assert.deepEqual(judge(record(), scripts), { pass: true, failures: [] });
    const result = judge(record(change), scripts);
    assert.equal(result.pass, false);
    assert.deepEqual(result.failures.map(f => f.rule), [rule]);
  });
}

test('count deltas respect distinct wishes and exempt the cat', () => {
  const two = record({ before: { ...empty, orders: 4 }, after: { ...empty, orders: 5, messages: 1 } });
  assert.ok(judge(two, customers.cat(1, 3)).pass);
  assert.ok(judge(two, [...scripts, { type: 'click', selector: 'button', intent: 'message' }]).pass);
  assert.ok(!judge(two, scripts).pass);
});

const long: Action[] = Array.from({ length: 400 }, (_, ms) => ({ type: 'wait', ms }));
const essential = [long[14], long[201], long[379]];
const replay: Run = async list => record(essential.every(a => list.includes(a))
  ? violations['page-error'] : violations['server-error']);

test('400 actions shrink to three, never accepting a different failure', async () => {
  const result = await shrink(replay, long, 'page-error');
  assert.deepEqual(result.best, essential);
  assert.ok(result.complete && result.tries <= 60);
});

test('a saved successful cut resumes with the prior try count', async () => {
  const cuts: number[] = [];
  const start = await shrink(replay, long, 'page-error', {
    maxTries: 6, onProgress(best) { cuts.push(best.length); },
  });
  assert.equal(start.complete, false);
  assert.equal(cuts.at(-1), start.best.length);
  const result = await shrink(replay, long, 'page-error', { start });
  assert.deepEqual(result.best, essential);
  assert.ok(result.tries > start.tries);
});

test('cache identical candidates and enforce time budget before replay', async () => {
  let calls = 0;
  const run = async () => { calls++; return record(); };
  await shrink(run, [long[0], long[0]], 'page-error');
  assert.equal(calls, 1);
  assert.equal((await shrink(run, long, 'page-error', { maxMs: 0 })).complete, false);
  assert.equal(calls, 1);
});

test('confirmation requires one common rule across three clean runs', async () => {
  let calls = 0;
  const result = await confirm(async () => record(++calls === 2 ? violations.unresponsive : violations['page-error']), scripts);
  assert.equal(calls, 3);
  assert.equal(result.status, 'unstable');
  assert.deepEqual(await confirm(replay, long), { status: 'confirmed', rules: ['page-error'] });
});

test('reject non-local targets before startup', async () => {
  const target = { ...moonlightSnacks(), baseURL: 'http://localhost.example.org' };
  await assert.rejects(runActions(target, [], { folder: 'runs/refused' }), /non-local/);
  assert.throws(() => localURL('//example.org', moonlightSnacks().baseURL), /non-local/);
  assert.equal(localURL('http://127.0.0.1').hostname, '127.0.0.1');
});

test('lost and late POSTs reach the server first and retain the server status', async () => {
  const events: string[] = [];
  const statuses: number[] = [];
  const route = {
    async fetch() { events.push('server'); return { status: () => 503 }; },
    async abort() { events.push('lost'); },
    async fulfill() { events.push('delivered'); },
  } as unknown as Route;
  await forwardPost(route, { type: 'loseReply' }, statuses);
  await forwardPost(route, { type: 'delayReply', ms: 1 }, statuses);
  assert.deepEqual(events, ['server', 'lost', 'server', 'delivered']);
  assert.deepEqual(statuses, [503, 503]);
});
