import type { Result } from './crew.ts';

// Cut-paper portraits: the same ink, paper and lantern light as the certificate.
const scenes = {
  'tunnel-rider': `
    <rect x="9" y="10" width="102" height="89" rx="25" fill="var(--ink)"/>
    <rect x="15" y="16" width="90" height="77" rx="20" stroke="var(--paper)"/>
    <path stroke="var(--light)" d="M21 42h10M18 51h19M82 65h16M88 72h15"/>
    <path fill="var(--light)" d="M24 94q5-34 31-31l25 31z"/>
    <path fill="var(--paper)" d="M39 38q24-27 32 3l5 12-6 1q-2 20-21 11l-5-9q-13-2-5-12z"/>
    <path fill="var(--light)" d="M32 44q-1-24 22-23 16 0 20 16L49 39l-8 8z"/>
    <path d="M59 45l5 2m-4 11h5"/>
    <g transform="rotate(12 85 60)"><rect x="77" y="43" width="18" height="32" rx="4" fill="var(--paper)"/><path d="M82 51l8 8m0-8-8 8m3 10h2"/></g>
    <path fill="var(--paper)" d="M65 92l10-22q7-9 7 1 14-5 6 10L80 94"/>
    <path stroke="var(--light)" d="M80 32v-2m6 2v-6m6 6V22"/>`,
  'cannot-wait': `
    <path fill="var(--light)" d="M15 96q0-31 26-32l26-4q25 5 30 36z"/>
    <g transform="rotate(16 53 43)">
      <path fill="var(--paper)" d="M32 31q35-33 44 3v11l6 8-8 2q-1 20-26 13L35 54Q18 51 29 41z"/>
      <path fill="var(--ink)" d="M32 44Q13 23 36 17L31 9l20 5q32-8 29 15L49 32l-6 16z"/>
      <path d="M53 40l8 3m6-1 5-3m-14 9v2m11-3v2M58 61q4-5 10-3"/>
    </g>
    <path fill="var(--paper)" d="M25 82l57-12 11-11q10-3 5 6 17 0 6 14l-19 4-52 15z"/>
    <path fill="var(--ink)" d="M65 71l12-3 5 19-13 2z"/>
    <circle cx="73" cy="78" r="12" fill="var(--paper)"/><path d="M73 70v8l6 3M89 45l5-9m2 14 11-5m-24-5v-8"/>`,
  'rapid-clicker': `
    <path fill="var(--ink)" d="M9 91h100v6H9z"/>
    <path fill="var(--light)" d="M43 91q1-28 36-28 23 1 26 28z"/><path d="M78 64l9 15h13m4 3q17-1 9-16"/>
    <g stroke="var(--light)" opacity=".65"><path d="M14 27l29-8q23-5 40 21M10 38l32-10q20-5 39 19M7 48h18M6 75h21"/></g>
    <path fill="var(--paper)" d="M15 54l29-14q16-7 30 2l17 14q6 11-6 9L67 54l11 10q3 9-7 7L56 62l7 9q0 9-9 5l-9-8q-7 14-26 9z"/>
    <path fill="var(--ink)" d="M8 53l14-5 9 31-20 5z"/>
    <path d="M95 41l7-13m-2 20 12-5M86 34l1-12"/>`,
  cat: `
    <path stroke-width="10" d="M80 74q31 4 26-17t4-25"/>
    <path fill="var(--light)" d="M32 80Q29 38 68 43q29-2 26 37z"/>
    <path fill="var(--paper)" d="M18 75h82l12 20H6z"/>
    <path d="M19 82h78M15 88h86M28 77l-4 15m19-15-1 11m16-11v11m15-11 2 11m12-11 4 15"/>
    <path fill="var(--light)" d="M18 39l2-26 19 13 15-1L71 9l2 31q7 27-27 28Q11 67 18 39z"/>
    <path d="M28 42l8 3m17 0 9-4m-21 9h7l-3 3zM9 48l16 3m-14 8 14-3m39-4 17-5m-16 9 16 3"/>
    <path fill="var(--paper)" d="M29 77q1-14 14-7 11 15-8 13zM60 76q3-16 15-5 7 14-10 11z"/>`,
};
export function portrait(customer: Result['customer']) {
  return `<svg aria-hidden="true" class="portrait" viewBox="0 0 120 108" stroke="var(--ink)" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.6" fill="none">${scenes[customer]}</svg>`;
}
