import type { ParityCase } from '../../src/types.ts';

/**
 * `console.table` of an object or array (Node v24.16.0 `lib/internal/console/constructor.js`
 * `table`): `properties` checked as an array, rows by `ObjectKeys`, a column per key of a
 * null-prototype map (its key order, headers strings), own properties only, `Values` only without
 * `properties`, the result `this.log`'s.
 */
const c: ParityCase = {
  code: `
    const { Console } = require('node:console');
    console.table([[1, 2]], [0]);
    console.table([[1, 2], [3]], [1, 0]);
    console.table([, 1]);
    console.table([1, { a: 2 }], ['a']);
    console.table([{ b: 1, 2: 'two', a: 3 }, { 1: 'one' }]);
    console.table([Object.create({ inherited: 1 }, { own: { value: 2, enumerable: true } })], ['own', 'inherited']);
    console.table({ x: { a: 1 }, y: 5 });
    try {
      console.table([1], 'ab');
    } catch (error) {
      console.log(error.code, error.message);
    }
    const c = new Console({ write() {} });
    c.log = () => 123;
    console.log(c.table([1]), c.table(1));
  `,
};

export default c;
