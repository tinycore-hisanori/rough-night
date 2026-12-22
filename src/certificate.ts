import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { customers } from './customers.ts';
import { criteria } from './criteria.ts';
import type { Result, Status } from './crew.ts';
import { entries, nightPath, type Entry } from './log.ts';

function esc(value: unknown) {
  return String(value ?? '—').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
function portrait(name: Result['customer']) {
  const features = {
    cat: '<path d="M9 29V6l17 13h12L55 6v23M5 42l18 2M41 44l18-2"/>',
    'rapid-clicker': '<path d="M36 3L18 20h13l-3 10 19-18H35z"/>',
    'cannot-wait': '<circle cx="47" cy="16" r="12"/><path d="M47 8v8l6 3"/>',
    'tunnel-rider': '<path d="M6 29a26 26 0 0152 0zM19 28v-7h26v7"/>',
  };
  return `<svg aria-hidden="true" width="58" height="58" viewBox="0 0 64 64" fill="#ffc879" stroke="#182039" stroke-width="3">
    <circle cx="32" cy="35" r="26" fill="#8ce4df"/>${Object.hasOwn(features, name) ? features[name] : ''}
    <path d="M22 33v6m20-6v6M26 48q6-6 12 0" fill="none"/></svg>`;
}
function grid(results: Result[], after: boolean) {
  let repaired = false;
  const samples = results.flatMap(r => {
    const runs = r.verdict && repaired === after ? [r.verdict.pass] : [];
    if (after) runs.push(...r.retest ?? []);
    if (r.status === 'fixed' || r.status === 'fixed-unverified') repaired = true;
    return runs.map(pass => ({ customer: r.customer, level: r.level, pass }));
  });
  const rows = Object.keys(customers).map(c => {
    const cols = [1, 2, 3].map(level => {
      const runs = samples.filter(s => s.customer === c && s.level === level);
      const label = !runs.length ? 'not tested' : runs.every(r => r.pass) ? 'PASS' : 'FAIL';
      return `<td>${label} (${runs.length})</td>`;
    });
    return `<tr><th>${esc(c)}</th>${cols.join('')}</tr>`;
  });
  return `<h2>${after ? 'After' : 'Before'} repair</h2><table><tr><th>Customer</th><th>1</th><th>2</th><th>3</th></tr>${rows.join('')}</table>`;
}
function card(r: Result, known: number) {
  const clip = r.clip && /^[\w-]+\/[\w-]+\/[\w.-]+\.webm$/.test(r.clip) ? `<a href="${esc(r.clip)}">Watch clip</a>` : 'No clip';
  const rule = r.rule ? criteria[r.rule] : r.verdict?.failures.map(f => criteria[f.rule]).join('; ');
  return `<article id="case-${esc(r.id)}">${portrait(r.customer)}<h3>Case ${esc(r.id)} · ${esc(r.customer)} · level ${esc(r.level)} · seed ${esc(r.seed)} · ${esc(r.status)}${known ? ` · known: ${known}` : ''}</h3>
    <p>${esc(rule)} · ${esc(r.inspection?.sentence)}</p><ol>${r.steps?.map(s => `<li>${esc(s)}</li>`).join('') ?? ''}</ol>
    <p>${clip} · Tirion commit <code>${esc(r.commit)}</code> ${esc(r.changes ?? '')} ${r.revert ? `reverted by ${esc(r.revert)}` : ''}</p>
    Gate: ${esc(r.gate ?? 'not run')} · Retest (full / short): ${esc(r.retest?.map(ok => ok ? 'PASS' : 'FAIL').join(' / ') || 'not run')}</article>`;
}
const groups: [string, Status[]][] = [['Fixed', ['fixed', 'fixed-unverified']], ['Not fixed', ['not-fixed', 'expected']],
  ['Needs a person', ['needs-human', 'crashed']], ['Unstable', ['unstable']]];
const hours = (ms = 0) => (ms / 3600000).toFixed(3);
export function render(rows: Entry[]) {
  const start = rows[0];
  const end = rows.at(-1);
  const results = rows.flatMap(r => r.result ?? []);
  const resumes = rows.filter(r => r.status === 'resumed');
  const known = new Map<string, number>();
  for (const r of results) {
    if (r.status === 'known' && r.knownOf) known.set(r.knownOf, (known.get(r.knownOf) ?? 0) + 1);
  }
  const sections = groups.map(([heading, statuses]) => `<h2>${heading}</h2>` +
    (results.filter(r => statuses.includes(r.status!)).map(r => card(r, known.get(r.id) ?? 0)).join('') || '<p>None.</p>'));
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Torture test certificate</title><style>
body{background:#10162b;color:#eff4ff;font:1rem/1.55 system-ui;margin:auto;max-width:52rem;padding:4vw;overflow-wrap:anywhere}
h1,h2,a{color:#8ce4df}h3,th{color:#ffc879}article,table{background:#18243e;border-radius:1rem;margin-bottom:1rem}
article{padding:1rem}svg{float:right}table{width:100%;font-size:clamp(.75rem,3vw,1rem);table-layout:fixed}td,th{padding:.4rem;text-align:left}
</style><main><h1>Torture test certificate</h1><strong>${esc(start?.target ?? 'Moonlight Snacks')}</strong>
<p>Before: ${esc(rows.find(r => r.before)?.before)}<br>After: ${esc(end?.after)}<br>Start: ${esc(start?.time)}<br>End: ${esc(end?.status === 'finished' ? end.time : 'unfinished')}</p>
<p>${hours(end?.workMs)} working hours · ${resumes.length} stops and resumes</p>
${resumes.map(r => `<p>Stopped for ${hours(r.stoppedMs)} h · resumed ${esc(r.time)} at ${esc(r.case)} / ${esc(r.step)}</p>`).join('')}
<p>${esc(end?.report ?? '')}</p>${results.some(r => r.verdict && !r.verdict.pass) ? '' : results.some(r => r.status === 'crashed')
      ? '<p>No failed verdicts recorded. Some cases crashed.</p>' : '<p>No failures found.</p>'}
${grid(results, false)}${grid(results, true)}<p>Case runs before and after the first retained repair. After includes both retests, even for reverted patches. Any failure marks the cell FAIL.</p>
${sections.join('')}</main></html>`;
}
export function certificate(root: string) {
  writeFileSync(join(root, 'certificate.html'), render(entries(root)));
}
if (import.meta.main) certificate(nightPath(process.argv[2] ?? ''));
