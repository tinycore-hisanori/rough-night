import type { Action } from './customers.ts';
import type { RunRecord } from './runner.ts';

export const criteria = {
  'page-error': 'No uncaught page errors',
  'server-error': 'No HTTP 5xx responses',
  'one-record': 'At most one new record per customer wish',
  'unresponsive': 'The page responds within three seconds afterwards',
};
export type Rule = keyof typeof criteria;
export type Failure = { rule: Rule; detail: string };
export type Verdict = { pass: boolean; failures: Failure[] };

export function distinctWishes(actions: Action[]) {
  return new Set(actions.flatMap(action => action.intent === undefined ? [] : [action.intent])).size;
}

export function judge(record: RunRecord, actions: Action[]): Verdict {
  const failures: Failure[] = [];
  const { before, after, pageErrors, statuses } = record;
  if (pageErrors.length) failures.push({ rule: 'page-error', detail: pageErrors.join('; ') });
  const errors = statuses.filter(code => code >= 500 && code < 600);
  if (errors.length) failures.push({ rule: 'server-error', detail: `HTTP ${errors.join(', ')}` });
  const wishes = distinctWishes(actions);
  const created = Math.max(0, after.orders - before.orders) + Math.max(0, after.messages - before.messages);
  if (wishes && created > wishes) {
    failures.push({ rule: 'one-record', detail: `${created} records for ${wishes} distinct wish(es)` });
  }
  if (!record.responsive) failures.push({ rule: 'unresponsive', detail: 'No page response within 3 seconds' });
  return { pass: failures.length === 0, failures };
}
