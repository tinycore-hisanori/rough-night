import type { Result, Repair } from './crew.ts';
import type { Entry } from './log.ts';
import { criteria } from './criteria.ts';

export const names = {
  'tunnel-rider': 'The tunnel rider', 'cannot-wait': 'The one who cannot wait',
  'rapid-clicker': 'The rapid clicker', cat: 'The cat',
};
const clock = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });
const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
export function local(value?: string) {
  const date = new Date(value ?? '');
  return Number.isNaN(+date) ? 'unknown' : `${clock.format(date)}, ${time.format(date)}`;
}
export const kept = (r: Result) => !r.revert && (r.status === 'fixed' || r.status === 'fixed-unverified');
export const repairs = (r: Result): Repair[] => [...r.previous ?? [], ...(r.commit || r.failedAt || r.revert ? [r] : [])];
export const waiting = (r: Result) => ['not-fixed', 'needs-human', 'unstable', 'crashed', 'fixed-unverified'].includes(r.status ?? '');
export const ruleOf = (r: Result) => r.rule ?? r.verdict?.failures[0]?.rule;
export function factsFor(rows: Entry[]) {
  const end = rows.at(-1);
  const results = rows.flatMap(row => row.result ?? []);
  const stops = rows.filter(row => row.status === 'resumed');
  const findings = results.filter(r => r.verdict?.pass === false || waiting(r));
  return {
    cases: results.length, failures: results.filter(r => r.verdict?.pass === false).length,
    repaired: results.filter(kept).length, undone: results.flatMap(repairs).filter(a => a.revert).length,
    waiting: results.filter(waiting).length, crashed: results.filter(r => r.status === 'crashed').length,
    workingHours: Number(((end?.workMs ?? 0) / 3600000).toFixed(2)),
    start: local(rows[0]?.time), end: local(end?.time), stops: stops.length, resumes: stops.map(r => local(r.time)),
    customers: [...new Set(results.map(r => names[r.customer]))],
    findings: findings.map(r => ({ customer: names[r.customer], level: r.level, rule: criteria[ruleOf(r)!],
      found: r.verdict?.failures.map(f => f.detail), outcome: r.status, waiting: waiting(r),
      attempts: repairs(r).map(a => ({ gate: a.gate, retest: a.retest, undone: !!a.revert, failedAt: a.failedAt })) })),
  };
}
export type Facts = Partial<ReturnType<typeof factsFor>> & { passed?: number };
export function template(f: Facts) {
  const n = f.cases ?? f.passed ?? 0;
  const count = f.failures ?? 0;
  return `Good morning. We ran ${n} ${n === 1 ? 'test' : 'tests'} and recorded ${count} failure${count === 1 ? '' : 's'}. ` +
    `We kept ${f.repaired ?? 0} repair${f.repaired === 1 ? '' : 's'} and undid ${f.undone ?? 0}. ` +
    (f.crashed ? `${f.crashed} tests crashed. ` : '') +
    (f.waiting ? `${f.waiting} ${f.waiting === 1 ? 'case needs' : 'cases need'} your attention.` : 'The keys are back on the hook.');
}
export function validReport(text: string, facts: Facts) {
  const numbers = text.match(/[+-]?\p{N}+(?:[.,]\p{N}+)*(?:[eE][+-]?\d+)?/gu) ?? [];
  const allowed = new Set(Object.values(facts).filter(v => typeof v === 'number').map(String));
  for (const date of [facts.start, facts.end, ...facts.resumes ?? []]) {
    for (const part of date?.match(/[+-]?\d+/g) ?? []) allowed.add(part);
  }
  return numbers.length > 0 && text.trim().split(/\s+/).length <= 90 && numbers.every(n => allowed.has(n))
    && !/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)\b/i.test(text.replace(/the one who cannot wait/gi, ''))
    && (!facts.failures || (/\b(fail(?:ed|ures?|ing|s)?|broke|broken|bugs?)\b/i.test(text)
      && !/\b(no|0|without) (?:tests? )?fail|\ball (?:\d+ )?tests passed/i.test(text)))
    && (!facts.crashed || /\bcrash(?:ed|es)?\b/i.test(text));
}
