/** A script that prints an order through `debug` (its `%O`/`%o` call `util.inspect`) and `console.log` (ADR-0663). */
export const DEBUG_INSPECT_LOCK = 'e2e-debug-inspect';

export const DEBUG_INSPECT_MAIN = `process.env.DEBUG = '*';
process.env.DEBUG_HIDE_DATE = '1';
process.env.DEBUG_COLORS = '0';
const { inspect } = require('node:util');
const debug = require('debug');
debug.log = (...args) => console.log(...args);
class Money {
  constructor(cents) { this.cents = cents; }
  [inspect.custom]() { return \`$\${(this.cents / 100).toFixed(2)}\`; }
}
const order = {
  id: 1007,
  customer: { name: 'Ada', tags: new Set(['vip', 'eu']), address: { city: 'Oslo', geo: { lat: 59.9, lon: 10.7 } } },
  lines: [{ sku: 'A-1', price: new Money(1999) }, { sku: 'B-2', price: new Money(500) }],
  totals: new Map([['net', new Money(2499)]]),
  created: new Date(0),
  note: null,
  get weight() { return 3; },
};
debug('shop')('order %O', order);
debug('shop')('inline %o', { ok: true, list: [1, 2, 3] });
console.log(order.lines, class Cart {}, [undefined, , Symbol('s')], -0, 10n);
console.log(Array.from({ length: 24 }, (_, i) => i * 37));
console.log(Object.assign(new Error('declined'), { stack: 'Error: declined', code: 'E_CARD', cause: { status: 402 } }));
console.log('%s ordered %d items: %j', order.customer.name, order.lines.length, { ok: 1 }, Buffer.from('rifty'));
const { Console } = console;
new Console(process.stdout).log('own console %s', new console.Console(process.stdout) instanceof Console);
class Logger extends Console { log(...args) { super.log('[shop]', ...args); } }
new Logger(process.stdout).group('a logger of its own');
`;

/** Node v24.16.0's output, checked against the live one in `no-coi/no-coi-debug-inspect.spec.ts`. */
export const DEBUG_INSPECT_OUTPUT = `shop order {
  id: 1007,
  customer: {
    name: 'Ada',
    tags: Set(2) { 'vip', 'eu' },
    address: { city: 'Oslo', geo: [Object] }
  },
  lines: [ { sku: 'A-1', price: $19.99 }, { sku: 'B-2', price: $5.00 } ],
  totals: Map(1) { 'net' => $24.99 },
  created: 1970-01-01T00:00:00.000Z,
  note: null,
  weight: [Getter]
}
shop inline { ok: true, list: [ 1, 2, 3 ] }
[ { sku: 'A-1', price: $19.99 }, { sku: 'B-2', price: $5.00 } ] [class Cart] [ undefined, <1 empty item>, Symbol(s) ] -0 10n
[
    0,  37,  74, 111, 148, 185,
  222, 259, 296, 333, 370, 407,
  444, 481, 518, 555, 592, 629,
  666, 703, 740, 777, 814, 851
]
[Error: declined] { code: 'E_CARD', cause: { status: 402 } }
Ada ordered 2 items: {"ok":1} <Buffer 72 69 66 74 79>
own console true
[shop] a logger of its own
`;
