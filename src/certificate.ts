import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { customers } from './customers.ts';
import { criteria } from './criteria.ts';
import type { Repair, Result } from './crew.ts';
import { entries, nightPath, type Entry } from './log.ts';
import { factsFor, kept, local, names, repairs, ruleOf, template, validReport, waiting } from './report.ts';
import { portrait } from './portraits.ts';

function esc(value: unknown) {
  return String(value ?? '—').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
const short = (id: string) => `<code>${esc(id.slice(0, 8))}</code>`;
const levels = {
  'tunnel-rider': ['1 lost reply', '2 lost replies', '3 lost replies'],
  'cannot-wait': ['½ s delay', '2 s delay', '3 × 5 s delays'],
  'rapid-clicker': ['2 clicks', '10 clicks', '10 clicks, late reply'],
  cat: ['50 keys', '500 keys', '2,000 keys incl. Enter'],
};
function grid(results: Result[]) {
  let failing = false;
  const mark = (pass: boolean) => pass ? '<b class="green">✓ PASS</b>' : '<b class="red">× FAIL</b>';
  const body = (Object.keys(customers) as Result['customer'][]).map(customer => {
    const cols = levels[customer].map((label, i) => {
      const runs = results.filter(r => r.customer === customer && r.level === i + 1).flatMap(r => {
        const first = r.verdict ? [r.verdict.pass] : r.status === 'passed' ? [true] : [];
        return kept(r) ? first.concat(r.retest ?? []) : first;
      });
      if (runs.at(-1) === false) failing = true;
      return `<td><small>${label}</small>${runs.length ? `${mark(runs[0])} → ${mark(runs.at(-1)!)}
        <small>${runs.length} run${runs.length === 1 ? '' : 's'}</small>` : 'Not tested'}</td>`;
    });
    return `<tr><th scope="row">${portrait(customer)}${names[customer]}</th>${cols.join('')}</tr>`;
  });
  return { failing, html: `<table><thead><tr><th>Customer</th><th>Level 1</th><th>Level 2</th><th>Level 3</th></tr></thead>
    <tbody>${body.join('')}</tbody></table>` };
}
function stamp(verdict: string) {
  return `<svg class="stamp ${verdict === 'NOT YET' ? 'red' : 'green'}" viewBox="0 0 180 180" role="img" aria-label="${verdict}">
    <g fill="none" stroke="currentColor"><circle cx="90" cy="90" r="85" stroke-width="4"/><circle cx="90" cy="90" r="78" stroke-dasharray="2 4" stroke-width="4"/>
    <path d="M27 63H153M27 117H153M80 37h20l-3 17H83zM86 37a4 4 0 0 1 8 0M81 54h18" stroke-width="2"/></g>
    <g fill="currentColor" text-anchor="middle" font-weight="900"><text x="90" y="98" font-size="24">${verdict.split(' AFTER')[0]}</text>
    <text x="90" y="137" font-size="12" letter-spacing="1">${verdict.includes('AFTER') ? 'AFTER REPAIR' : '★  RN  ★'}</text></g></svg>`;
}
function clip(r: Result) {
  if (!r.clip || !/^[\w-]+\/[\w-]+\/[\w.@ -]+\.webm$/i.test(r.clip)) return '';
  const url = r.clip.split('/').map(encodeURIComponent).join('/');
  return `<video controls muted playsinline preload="metadata" src="${esc(url)}" aria-label="Case ${esc(r.id)} recording"></video>`;
}
function plain(step: string) {
  return step.replace('Open /#products', 'Open the products page')
    .replace('Drop the next reply after the server receives the POST', 'The train enters a tunnel: the shop gets the order, the customer gets no answer')
    .replace('Delay the next POST reply', 'Delay the shop’s next reply');
}
function repairStory(a: Repair) {
  if (a.failedAt) return `<p>Repair stopped before commit: ${esc(a.failedAt)}.</p>`;
  const files = a.changes?.trim().split('\n').filter(line => !/^\s*\d+ files? changed/.test(line))
    .map(line => line.split('|')[0].trim()).join(', ');
  const tests = a.retest?.map((ok, i) => `${i ? 'short' : 'full'} script ${ok ? 'passed' : 'failed'}`).join('; ');
  return `<p>Tirion ${files ? `changed ${esc(files)}` : 'made a repair'} ${a.commit ? short(a.commit) : ''}.
    Quality gate: ${esc(a.gate ?? 'not recorded')}.
    ${tests ? `The customer came back: ${tests}.` : 'No return visit recorded.'}
    ${a.revert ? `<strong class="red">Undone</strong> by ${short(a.revert)}.` : ''}</p>`;
}
const happened = {
  'one-record': 'The shop made more than 1 record for a single request.',
  'page-error': 'The page hit an error it could not handle.',
  'server-error': 'The shop’s server returned an error.',
  unresponsive: 'The page stopped responding for at least 3 seconds.',
};
function recordCount(r: Result) {
  const detail = r.verdict?.failures.find(f => f.rule === 'one-record')?.detail;
  const counts = detail?.match(/^(\d+) records for (\d+) distinct/);
  return counts ? `<p>${counts[1]} records for ${counts[2]} customer request${counts[2] === '1' ? '' : 's'}.</p>` : '';
}
function story(group: Result[], index: number) {
  const first = group[0];
  const rule = ruleOf(first);
  const shortest = group.filter(r => r.steps?.length).sort((a, b) => a.steps!.length - b.steps!.length)[0];
  const levels = [...new Set(group.map(r => r.level))].sort((a, b) => a - b);
  return `<article id="story-${index}"><h3>${esc(names[first.customer])} · Level${levels.length > 1 ? 's' : ''} ${esc(levels.join(', '))}</h3>
    <p>${esc(rule ? happened[rule] : first.inspection?.sentence ?? 'The test did not finish normally.')}</p>
    ${shortest ? `<h4>Shortest recorded steps · level ${esc(shortest.level)}</h4><ol>${shortest.steps!.map(s => `<li>${esc(plain(s))}</li>`).join('')}</ol>` : ''}
    ${group.map(r => `<section><h4>Level ${esc(r.level)} · Case ${esc(r.id)}</h4>
      ${clip(r)}${recordCount(r)}${repairs(r).map(repairStory).join('')}
      ${!kept(r) && r.inspection?.decision !== 'bug' && r.inspection ? `<p>${esc(r.inspection.sentence)}</p>` : ''}
      <p>${esc(outcomes[r.status!] ?? r.status)}</p></section>`).join('')}</article>`;
}
const outcomes = {
  'needs-human': 'Review the evidence and decide whether this was intended.',
  'not-fixed': 'Still open. Reproduce with the full script before repairing.',
  'fixed-unverified': 'Repair kept. Run the skipped quality gate.', fixed: 'Repair kept.',
  unstable: 'Could not repeat reliably. Check the recording.', crashed: 'Test crashed. Check the log and rerun.',
  expected: 'The inspector judged this expected.', known: 'Repeat of a known finding.', passed: 'Passed.',
};
function appendix(rows: Entry[], results: Result[], id: string) {
  return `<details><summary>Technical appendix</summary><p>Night ${esc(id)} · Before ${esc(rows.find(r => r.before)?.before)} · After ${esc(rows.at(-1)?.after)}</p>
    ${rows.filter(r => r.node || r.status === 'resumed').map(r => `<p>${r.status === 'resumed' ? `Stopped for about ${Math.round((r.stoppedMs ?? 0) / 1000)} s; resumed at ${esc(r.case)} / ${esc(r.step)} · ` : ''}${local(r.time)} · Node ${esc(r.node)} · Omega ${esc(r.omega)} · Crew ${esc(r.crewCommit)}</p>`).join('')}
    ${results.map(r => `<p>Case ${esc(r.id)} · ${esc(r.customer)} / ${esc(r.level)} · seed ${esc(r.seed)} · ${esc(r.status)}
      ${r.knownOf ? ` · repeat of ${esc(r.knownOf)}` : ''}${r.verdict?.failures.map(f => `<br>${esc(criteria[f.rule])}: ${esc(f.detail)}`).join('') ?? ''}
      ${repairs(r).map(a => `<br>${esc(a.commit ?? a.failedAt)} ${a.revert ? `→ reverted by ${esc(a.revert)}` : ''}`).join('')}</p>`).join('')}
    ${rows.filter(r => r.why).map(r => `<p>${local(r.time)} · ${esc(r.step)}: ${esc(r.why)}</p>`).join('')}</details>`;
}

const style = `
:root{--ink:#202632;--paper:#fff9ea;--light:#f69c38}
body{background:#111926;color:var(--ink);font:1rem/1.55 system-ui,sans-serif;margin:0;padding:4vw}
main{background:var(--paper);margin:auto;max-width:62rem;padding:4%;border:6px double var(--ink);outline:6px solid var(--paper);overflow-wrap:anywhere}
header{display:flex;align-items:center;justify-content:space-between;gap:1rem}
h1,h2,h3,blockquote{font-family:Georgia,serif;line-height:1.15;text-wrap:balance}
h1{font-size:clamp(2rem,5vw,4.3rem);margin:.25em 0;letter-spacing:-.04em}
h2{margin:1.7em 0 .6em;font-size:1.9rem;border-bottom:2px solid;padding-bottom:.3em}
h3{font-size:1.55rem;margin:0}h4{margin:1em 0 .3em}
.stamp{width:23%;flex:none;transform:rotate(-11deg)}.red{color:#992c22}.green{color:#196344}
blockquote{border-left:.35rem solid var(--light);margin:1.5rem 0;padding:.3em 1em;font-size:1.35rem;line-height:1.4}
.numbers{display:grid;grid-template-columns:repeat(7,1fr);text-align:center;border-block:1px solid;padding:1em 0;gap:.6rem;font-size:.85rem}
.numbers strong{display:block;font: bold 2rem Georgia,serif;font-variant-numeric:tabular-nums}
a{color:inherit;text-decoration-thickness:2px;text-underline-offset:3px}li{margin-bottom:.35em}li::marker{font-weight:bold}
table{border-collapse:collapse;width:100%;table-layout:fixed;text-align:center}th,td{padding:.6em .2em;border-bottom:1px solid #b9b2a5}
thead{background:var(--ink);color:var(--paper)}.portrait{display:block;width:7.5rem;max-width:100%;margin:auto}small{display:block;margin:.3em 0}b{white-space:nowrap}
article{padding:1.4rem 0;border-bottom:3px double}section{display:flow-root;border-top:1px dotted;margin-top:1em}
video{float:left;width:42%;margin:.7em 1.5em .6em 0;background:var(--ink);border-radius:.3em}summary{cursor:pointer;font-weight:bold}details{margin-top:2rem}
@media(max-width:720px){body{padding:12px}main{padding:12px}header{gap:.3rem}header>div{min-width:0}header strong{font-size:.8rem}.stamp{width:32%}
.numbers{grid-template-columns:repeat(3,1fr)}.numbers div:last-child{grid-column:2}table{font-size:.8rem}td b{display:block}video{width:100%;float:none;margin:.5em 0}ol,ul{padding-left:1.4rem}}
@media(prefers-reduced-motion:reduce){*{animation:none;transition:none;scroll-behavior:auto}}
@media print{body{background:white;padding:0;font-size:10pt}main{padding:1rem;outline:none}video{display:none}section,tr,header,.numbers{break-inside:avoid}h2,h3,h4{break-after:avoid}thead{color:var(--ink);background:none}.portrait{width:5rem}}
`;
export function render(rows: Entry[], id = rows[0]?.time.replace(/[:.]/g, '-') ?? 'unassigned') {
  const results = rows.flatMap(r => r.result ?? []);
  const f = factsFor(rows);
  const end = rows.at(-1);
  const handover = rows.findLastIndex(r => r.step === 'reporter' && r.status === 'started');
  const supplied = handover < 0 ? f : factsFor(rows.slice(0, handover + 1));
  const report = end?.report && validReport(end.report, supplied) ? end.report : template(f);
  const table = grid(results);
  const verdict = table.failing || f.crashed || !results.length || end?.status !== 'finished' ? 'NOT YET'
    : f.repaired ? 'PASSED AFTER REPAIR' : 'PASSED';
  const groups = Object.values(Object.groupBy(results.filter(r => r.status !== 'passed'), r => `${r.customer}:${ruleOf(r) ?? r.status}`));
  const tasks = groups.flatMap((group, i) => {
    const open = group.filter(waiting);
    return [...new Set(open.map(r => r.status!))].map(status => {
      const levels = [...new Set(open.filter(r => r.status === status).map(r => r.level))].sort((a, b) => a - b);
      return `<li><a href="#story-${i}">${esc(names[group[0].customer])} · ${levels.length > 1 ? 'levels' : 'level'} ${esc(levels.join(', '))}</a> — ${esc(outcomes[status])}</li>`;
    });
  });
  const counts = { tests: f.cases, 'failures found': f.failures, repaired: f.repaired, undone: f.undone,
    'waiting for you': f.waiting, 'hours unattended': f.workingHours, 'times the plug was pulled': f.stops };
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Rough Night · Test certificate</title><style>${style}</style><main>
    <header><div><strong>ROUGH NIGHT · № ${esc(id.replace(/\D/g, '') || id)}</strong>
      <h1>Test certificate</h1><strong>${esc(rows[0]?.target ?? 'Shop reliability')}</strong>
      <div>${f.start} — ${end?.status === 'finished' ? f.end : 'unfinished'}</div></div>${stamp(verdict)}</header>
    <blockquote>${esc(report)}</blockquote><div class="numbers">${Object.entries(counts).map(([label, n]) => `<div><strong>${n}</strong>${label}</div>`).join('')}</div>
    <h2>What needs you</h2>${tasks.length ? `<ul>${tasks.join('')}</ul>` : '<p>No handovers recorded.</p>'}
    <h2>Customer trials</h2><p>First → last result in each cell. Runs include both return visits for kept repairs, never those for undone repairs.</p>${table.html}
    <h2>Case stories</h2>${groups.map((group, index) => story(group, index)).join('') || '<p>No failures found. No repair tools needed.</p>'}
    ${appendix(rows, results, id)}</main></html>`;
}
export function certificate(root: string) {
  writeFileSync(join(root, 'certificate.html'), render(entries(root), basename(root)));
}
if (import.meta.main) certificate(nightPath(process.argv[2] ?? ''));
