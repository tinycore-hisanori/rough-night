import { judge, type Rule } from './criteria.ts';
import type { Action } from './customers.ts';
import type { RunRecord } from './runner.ts';

/** Each invocation owns a fresh reset and browser context. */
export type Run = (actions: Action[]) => Promise<RunRecord>;

export async function confirm(run: Run, actions: Action[]) {
  const rounds: Rule[][] = [];
  for (let i = 0; i < 3; i++) {
    const verdict = judge(await run(actions), actions);
    rounds.push(verdict.failures.map(failure => failure.rule));
  }
  const rules = rounds[0].filter(rule => rounds.every(round => round.includes(rule)));
  return { status: rules.length ? 'confirmed' as const : 'unstable' as const, rules };
}

export type Checkpoint = { best: Action[]; tries: number; cursor?: { size: number; i: number; changed: boolean } };
export interface ShrinkOptions {
  start?: Checkpoint;
  checkpoint?: (progress: Checkpoint) => void;
  maxTries?: number;
  maxMs?: number;
  onProgress?: (best: Action[], tries: number) => void | Promise<void>;
}

function candidates(run: Run, rule: Rule, options: ShrinkOptions) {
  const cache = new Map<string, boolean>();
  const end = performance.now() + Math.min(options.maxMs ?? Infinity, 900000);
  const limit = Math.min(options.maxTries ?? Infinity, 60);
  let tries = options.start?.tries ?? 0;
  return {
    get tries() { return tries; },
    async fails(actions: Action[]) {
      const key = JSON.stringify(actions);
      const cached = cache.get(key);
      if (cached !== undefined) return cached;
      if (tries >= limit || performance.now() >= end) return undefined;
      tries++;
      const verdict = judge(await run(actions), actions);
      const failed = verdict.failures.some(failure => failure.rule === rule);
      cache.set(key, failed);
      return failed;
    },
  };
}

/** Complement-based ddmin: sweep disjoint chunks, then refine the survivors. */
export async function shrink(run: Run, actions: Action[], rule: Rule, options: ShrinkOptions = {}) {
  const test = candidates(run, rule, options);
  let best = options.start?.best ?? actions;
  let cursor = options.start?.cursor;
  let size = cursor?.size ?? Math.ceil(best.length / 2);
  while (size > 0) {
    let changed = cursor?.changed ?? false;
    for (let i = cursor?.i ?? 0; i < best.length;) {
      const candidate = [...best.slice(0, i), ...best.slice(i + size)];
      const fails = await test.fails(candidate);
      if (fails === undefined) return { best, tries: test.tries, complete: false };
      if (fails) {
        best = candidate;
        changed = true;
        await options.onProgress?.(best, test.tries);
      } else i += size;
      options.checkpoint?.({ best, tries: test.tries, cursor: { i, size, changed } });
    }
    cursor = undefined;
    if (size === 1 && !changed) break;
    size = Math.min(best.length, Math.ceil(size / 2));
  }
  return { best, tries: test.tries, complete: true };
}
