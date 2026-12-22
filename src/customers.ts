export type Level = 1 | 2 | 3;
export type Reply = { type: 'delayReply'; ms: number } | { type: 'loseReply' } | { type: 'normalReply' };
export type Action = { intent?: string } & (
  | { type: 'goto'; page: string }
  | { type: 'add'; product: number }
  | { type: 'fill'; field: string; value: string }
  | { type: 'click'; selector: string }
  | { type: 'burst'; selector: string; count: number; ms: number }
  | { type: 'key'; key: string }
  | { type: 'wait'; ms: number }
  | Reply
);

function random(seed: number) {
  let state = seed >>> 0;
  return (limit: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 2 ** 32 * limit);
  };
}

const cart = (): Action => ({ type: 'click', selector: 'nav .cart' });
const name = (): Action => ({ type: 'fill', field: 'Customer name', value: 'Night Owl' });
const selector = 'form button:has-text("Place order")';
const intent = 'one midnight snack';
const submit = (): Action => ({ type: 'click', selector, intent });

function visit(seed: number): Action[] {
  const pick = random(seed);
  const category = ['Sweet', 'Savory', 'Baked', 'Drinks'][pick(4)];
  return [
    { type: 'goto', page: '/#products' },
    { type: 'click', selector: `.filters button:text-is("${category}")` },
    { type: 'wait', ms: 25 + pick(125) },
    { type: 'click', selector: '.filters button:text-is("All")' },
    { type: 'add', product: 1 }, cart(), name(),
    { type: 'fill', field: 'Delivery note', value: `Leave at door ${1 + pick(99)}` },
  ];
}

export function tunnelRider(seed: number, level: Level): Action[] {
  const actions = visit(seed);
  for (let i = 0; i < level; i++) actions.push({ type: 'loseReply' }, submit());
  return [...actions, { type: 'normalReply' }, submit()];
}

export function cannotWait(seed: number, level: Level): Action[] {
  const actions = visit(seed);
  const ms = [500, 2000, 5000][level - 1];
  for (let i = 0; i < (level === 3 ? 3 : 1); i++) {
    actions.push({ type: 'delayReply', ms }, submit(),
      { type: 'click', selector: 'nav a[href="#products"]:not(.brand)' }, cart(), name());
  }
  return [...actions, { type: 'normalReply' }, submit()];
}

export function rapidClicker(seed: number, level: Level): Action[] {
  const actions = visit(seed);
  if (level === 3) actions.push({ type: 'delayReply', ms: 2000 });
  actions.push({ type: 'burst', selector, intent, count: level === 1 ? 2 : 10, ms: level === 1 ? 300 : 1000 });
  return actions;
}

export function cat(seed: number, level: Level): Action[] {
  const actions = visit(seed);
  const pick = random(seed);
  const rows = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
  const length = [50, 500, 2000][level - 1];
  let row = rows[0];
  let column = 0;
  for (let i = 0; i < length; i++) {
    if (i % 12 === 0) {
      row = rows[pick(rows.length)];
      column = pick(row.length);
    }
    const key = level === 3 && i % 100 < 2 ? ['Tab', 'Enter'][i % 100] : row[column];
    actions.push({ type: 'key', key });
    column += column === 0 || (column < row.length - 1 && pick(2)) ? 1 : -1;
  }
  return actions;
}

export const customers = {
  'tunnel-rider': tunnelRider, 'cannot-wait': cannotWait, 'rapid-clicker': rapidClicker, cat,
};
