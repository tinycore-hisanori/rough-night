import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { criteria, judge } from './criteria.ts';
import { customers, type Level } from './customers.ts';
import { runActions } from './runner.ts';
import { confirm, shrink, type Run } from './shrink.ts';
import { moonlightSnacks } from './target.ts';

function settings() {
  const { values } = parseArgs({ options: {
    customer: { type: 'string' }, level: { type: 'string' }, seed: { type: 'string' }, shrink: { type: 'boolean' },
  } });
  const { customer } = values;
  const seed = Number(values.seed);
  const level = Number(values.level);
  if (!customer || !Object.hasOwn(customers, customer) || ![1, 2, 3].includes(level) || !Number.isSafeInteger(seed)) {
    throw new Error(`Use --customer (${Object.keys(customers).join('|')}) --level (1|2|3) --seed INTEGER [--shrink]`);
  }
  return { customer: customer as keyof typeof customers, seed, level: level as Level, shrink: !!values.shrink };
}

async function main() {
  const config = settings();
  const { customer, seed, level } = config;
  const actions = customers[customer](seed, level);
  await mkdir('runs', { recursive: true });
  const root = await mkdtemp(join('runs', `${customer}-${level}-${seed}-`));
  const save = (file: string, data: unknown) => writeFile(join(root, file), JSON.stringify(data, null, 2));
  await save('test.json', { ...config, criteria, actions });
  console.log(`${customer}, level ${level}, seed ${seed}. Evidence: ${root}`);
  let attempt = 0;
  const run: Run = async list => {
    const folder = join(root, String(++attempt));
    const record = await runActions(moonlightSnacks(), list, { folder });
    await save(join(String(attempt), 'verdict.json'), judge(record, list));
    return record;
  };
  const result = judge(await run(actions), actions);
  if (result.pass) return console.log('Passed all four checks (one-record applies only to named wishes).');
  for (const failure of result.failures) console.log(`Failed: ${failure.detail}`);
  process.exitCode = 1;
  if (!config.shrink) return;
  const confirmation = await confirm(run, actions);
  await save('confirmation.json', confirmation);
  const rule = confirmation.rules.find(id => result.failures.some(f => f.rule === id));
  if (!rule) return console.log('Unstable: no original failure repeated in all three replays.');
  console.log(`Confirmed failure: ${criteria[rule]}. Shrinking…`);
  const reduced = await shrink(run, actions, rule, {
    onProgress: (best, tries) => save('checkpoint.json', { rule, best, tries }),
  });
  await save('shrink.json', { rule, ...reduced });
  console.log(`${reduced.best.length} actions remain after ${reduced.tries} tries${reduced.complete ? '.' : ' (limit reached).'}`);
}

if (import.meta.main) await main();
