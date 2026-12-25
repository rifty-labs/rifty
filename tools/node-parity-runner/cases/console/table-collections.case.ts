import type { ParityCase } from '../../src/types.ts';

/** `console.table` walks a Map or a Set by its own iterator and prints a Set's value once;
 * a timer reads its label twice. */
const c: ParityCase = {
  code: `
    const { inspect } = require('node:util');
    let printed = 0;
    console.table(new Set([{ [inspect.custom]() { return 'item' + ++printed; } }]));
    console.log(printed);
    class Active extends Map { *[Symbol.iterator]() { yield ['enabled', true]; yield { 0: 'k', 1: 'v' }; } }
    console.table(new Active([['disabled', false]]));
    class Few extends Set { *[Symbol.iterator]() { yield 'one'; } }
    console.table(new Few([1, 2, 3]));
    const order = [];
    const seen = (name) => ({ [inspect.custom]() { order.push(name); return name; } });
    console.table(new Map([[seen('k1'), seen('v1')], [seen('k2'), seen('v2')]]));
    console.log(order.join());
    const pair = [{ [inspect.custom]() { pair[1] = 42; return 'key'; } }, 1];
    class One extends Map { *[Symbol.iterator]() { yield pair; } }
    console.table(new One([pair]));
    const { Console } = require('node:console');
    const { Writable } = require('node:stream');
    const own = new Console(new Writable({ write(chunk, encoding, done) { done(); } }));
    for (const method of ['time', 'timeLog', 'timeEnd', 'count']) {
      let read = 0;
      own[method]({ toString() { read++; return 'label'; } });
      console.log(method, read);
    }
    own.time('first');
    own.time('second');
    own.log = (_, name) => console.log(name);
    let reads = 0;
    own.timeEnd({ toString: () => (++reads === 1 ? 'first' : 'second') });
  `,
};

export default c;
