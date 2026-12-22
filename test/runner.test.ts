import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { errors, type Browser, type Route } from 'playwright';
import { runActions } from '../src/runner.ts';
import type { Target } from '../src/target.ts';

function fixture() {
  const events: string[] = [];
  let orders = 0;
  const target: Target = {
    baseURL: 'http://localhost:4100',
    async start() { events.push('reset and start'); },
    async stop() { events.push('stop'); },
    async counts() { return { orders, messages: 0, totalStock: 20 - orders }; },
  };
  const route = {
    request: () => ({ method: () => 'POST', url: () => target.baseURL + '/api/orders' }),
    async fetch() { orders++; return { status: () => 201 }; },
    async abort() { events.push('lost'); },
    async fulfill() { events.push('sent'); },
  } as unknown as Route;
  let handle: (request: Route) => Promise<void>;
  const page = {
    on() {}, setDefaultTimeout() {}, setDefaultNavigationTimeout() {},
    async evaluate() { return true; },
    async route(_pattern: string, handler: typeof handle) { handle = handler; },
    locator(selector: string) {
      return { async click() {
        if (selector === 'missing') throw new errors.TimeoutError('missing');
        if (selector === 'broken') throw new Error('browser disconnected');
        await handle(route);
      } };
    },
  };
  const context = { async newPage() { return page; }, async close() { events.push('context closed'); } };
  const browser = { async newContext() { return context; }, async close() { events.push('browser closed'); } };
  return { target, events, launch: async () => browser as unknown as Browser };
}

test('runner logs skips, applies loss only once and cleans up', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'rough-night-'));
  t.after(() => rm(folder, { recursive: true }));
  const { target, events, launch } = fixture();
  const record = await runActions(target, [
    { type: 'loseReply' }, { type: 'click', selector: 'missing' },
    { type: 'click', selector: 'submit', intent: 'food' }, { type: 'click', selector: 'submit', intent: 'food' },
  ], { folder, launch });
  assert.equal(record.after.orders - record.before.orders, 2);
  assert.deepEqual(record.statuses, [201, 201]);
  assert.equal(record.responsive, true);
  assert.deepEqual(events, ['reset and start', 'lost', 'sent', 'context closed', 'browser closed', 'stop']);
  const log = await readFile(join(folder, 'actions.jsonl'), 'utf8');
  assert.deepEqual(log.trim().split('\n').map(line => JSON.parse(line)), record.log);
  assert.deepEqual(record.log.map(entry => entry.skipped), [false, true, false, false]);
});

test('unexpected action errors still close context, browser and server', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'rough-night-'));
  t.after(() => rm(folder, { recursive: true }));
  const { target, events, launch } = fixture();
  await assert.rejects(runActions(target, [{ type: 'click', selector: 'broken' }], { folder, launch }), /disconnected/);
  assert.deepEqual(events, ['reset and start', 'context closed', 'browser closed', 'stop']);
});
