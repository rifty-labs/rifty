import type { ParityCase } from '../../src/types.ts';

/**
 * `console.table` of a Map, a Set and nested cells, `count`/`time` labels, `trace` and the
 * `groupIndentation` checks (Node `lib/internal/console/constructor.js`, `lib/internal/cli_table.js`).
 */
const c: ParityCase = {
  code: `
    const { Console } = require('node:console');
    const lines = [];
    const { Writable } = require('node:stream');
    const stdout = new Writable({ decodeStrings: false, write(text, _, done) { lines.push(text); done(); } });
    const print = (options) => new Console({ stdout, ...options });
    const own = print();
    require('node:process').removeAllListeners('warning').on('warning', (warning) => console.log('warning', warning.name, warning.message));
    own.table(new Map([['x', 2], [{ a: 1 }, [1, 2, 3, 4]]]));
    own.table(new Map());
    own.table(new Set(['a', { b: { c: 1 } }]));
    own.table([{ n: [1, 2, 3, 4], o: { a: { b: { c: 1 } } }, many: { a: 1, b: 2, c: 3 } }, 5, () => 1]);
    own.table([{ name: '日本', e: '😀' }, { name: 'abc', e: 'e\\u0301' }]);
    own.table(new Uint8Array([1, 2]));
    own.table({ a: { x: 1, y: 2 }, b: { x: 3 } }, ['x', 'z']);
    own.table([]);
    print({ inspectOptions: { colors: true } }).table([{ a: 1, b: 'x' }]);
    own.group('g');
    own.table([[1]]);
    own.log({ a: 'x'.repeat(80), b: 'y' });
    own.groupEnd();
    for (const label of [1, '1', undefined, null, {}]) own.count(label);
    own.countReset('nope');
    own.countReset(1);
    own.count('1');
    own.time(1);
    own.time('1');
    own.timeEnd('1');
    own.timeEnd('1');
    own.timeLog('gone', 1);
    try { own.count(Symbol('s')); } catch (error) { console.log(error.message); }
    own.trace('at %s', 'here', { a: 1 });
    for (const groupIndentation of [1001, -1, 1.5, '2', null, 0]) {
      try {
        const indented = print({ groupIndentation });
        indented.group('in');
        indented.log('x\\ny');
      } catch (error) { console.log(error.code, error.message); }
    }
    setTimeout(() => console.log(lines.join('').replace(/: [\\d.]+ms/g, ': <n>ms').replace(/(\\n +at )(?!.*:36:)[^\\n]*/g, '')), 20);
  `,
};

export default c;
