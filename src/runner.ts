import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium, errors, type Browser, type Page, type Route } from 'playwright';
import type { Action, Reply } from './customers.ts';
import { localURL, type Counts, type Target } from './target.ts';

export interface RunRecord {
  consoleErrors: string[];
  pageErrors: string[];
  statuses: number[];
  before: Counts;
  after: Counts;
  responsive: boolean;
  log: { action: Action; skipped: boolean }[];
}

export async function forwardPost(route: Route, reply: Reply, statuses: number[]) {
  const response = await route.fetch({ maxRedirects: 0 });
  statuses.push(response.status()); // Include server failures even when the reply is lost.
  if (reply.type === 'loseReply') return route.abort('failed');
  if (reply.type === 'delayReply') await sleep(reply.ms);
  await route.fulfill({ response });
}

function monitor(page: Page, record: RunRecord, origin: string) {
  page.on('pageerror', error => record.pageErrors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') record.consoleErrors.push(message.text());
  });
  page.on('response', response => {
    if (response.request().method() !== 'POST') record.statuses.push(response.status());
  });
  let next: Reply = { type: 'normalReply' };
  let submitted = Promise.withResolvers<void>();
  const pending = new Set<Promise<void>>();
  const failures: unknown[] = [];
  return {
    set(reply: Reply) { next = reply; },
    nextPost() { return submitted.promise; },
    async handle(route: Route) {
      const request = route.request();
      if (new URL(request.url()).origin !== origin) return route.abort('blockedbyclient');
      if (request.method() !== 'POST') return route.continue();
      const reply = next;
      next = { type: 'normalReply' };
      const task = forwardPost(route, reply, record.statuses).catch(async error => {
        failures.push(error);
        await route.abort().catch(() => {});
      });
      pending.add(task);
      submitted.resolve();
      submitted = Promise.withResolvers<void>();
      await task;
      pending.delete(task);
    },
    async drain() {
      await Promise.all(pending);
      if (failures.length) throw failures[0];
    },
  };
}

async function burst(page: Page, action: Extract<Action, { type: 'burst' }>) {
  const button = page.locator(action.selector);
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  if (!box) return false;
  const start = performance.now();
  // Physical clicks stay on schedule even when the app disables the button.
  for (let i = 0; i < action.count; i++) {
    const due = start + i * action.ms / action.count;
    await sleep(Math.max(0, due - performance.now()));
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
  return true;
}

async function perform(page: Page, base: URL, action: Action, replies: ReturnType<typeof monitor>) {
  switch (action.type) {
    case 'goto': {
      const url = localURL(action.page, base.href);
      if (url.origin !== base.origin) throw new Error('Navigation outside target');
      await page.goto(url.href);
      break;
    }
    case 'add': await page.locator('.product button').nth(action.product - 1).click(); break;
    case 'fill': await page.getByLabel(action.field).fill(action.value); break;
    case 'click': await page.locator(action.selector).click(); break;
    case 'burst': return burst(page, action);
    case 'key': await page.keyboard.press(action.key); break;
    case 'wait': await sleep(action.ms); break;
    default: replies.set(action);
  }
  return true;
}

async function responds(page: Page): Promise<boolean> {
  const timeout = AbortSignal.timeout(3000);
  const expired = new Promise<false>(resolve => timeout.addEventListener('abort', () => resolve(false)));
  return Promise.race([expired, page.evaluate(() => !!document.body).catch(() => false)]);
}

async function exercise(page: Page, base: URL, actions: Action[], record: RunRecord, folder: string) {
  const replies = monitor(page, record, base.origin);
  await page.route('**/*', replies.handle);
  page.setDefaultTimeout(1500);
  page.setDefaultNavigationTimeout(10000);
  const file = join(folder, 'actions.jsonl');
  await writeFile(file, '');
  for (const action of actions) {
    const post = replies.nextPost();
    const done = await perform(page, base, action, replies).catch(error => {
      if (error instanceof errors.TimeoutError && action.type !== 'goto') return false;
      throw error;
    });
    // Wait for interception, not delivery. A reduced script may submit an invalid form.
    if (done && action.intent) await Promise.race([post, sleep(500)]);
    const entry = { action, skipped: !done };
    record.log.push(entry);
    await appendFile(file, JSON.stringify(entry) + '\n');
  }
  await replies.drain();
  record.responsive = await responds(page);
}

export interface RunOptions {
  folder: string;
  launch?: () => Promise<Browser>;
}

export async function runActions(target: Target, actions: Action[], options: RunOptions): Promise<RunRecord> {
  const base = localURL(target.baseURL);
  const { folder } = options;
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'script.json'), JSON.stringify(actions, null, 2));
  let browser: Browser | undefined;
  try {
    await target.start();
    const before = await target.counts();
    const record: RunRecord = {
      before, after: before, consoleErrors: [], pageErrors: [], statuses: [], log: [], responsive: false,
    };
    browser = await (options.launch?.() ?? chromium.launch({ headless: true }));
    const context = await browser.newContext({ recordVideo: { dir: folder }, serviceWorkers: 'block' });
    try {
      await exercise(await context.newPage(), base, actions, record, folder);
      record.after = await target.counts();
    } finally {
      await context.close();
    }
    await writeFile(join(folder, 'record.json'), JSON.stringify(record, null, 2));
    return record;
  } finally {
    try { await browser?.close(); }
    finally { await target.stop(); }
  }
}
