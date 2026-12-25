import type { ParityCase } from '../../src/types.ts';

/** How a console prints as a value (`{ logger: console }`), its tag, prototype and `instanceof`. */
const c: ParityCase = {
  code: `
    const own = require('node:console');
    const { Console } = own;
    const { inspect } = require('node:util');
    const made = new Console({ write() {} });
    for (const each of [own, made]) {
      console.log(inspect({ logger: each }, { depth: 0 }), inspect(each).split('\\n')[0]);
      console.log(Object.getOwnPropertyDescriptor(each, Symbol.toStringTag), String(each), each instanceof Console);
      console.log(Object.getPrototypeOf(each) === Console.prototype);
    }
    console.log(Object.keys(Object.getPrototypeOf(own)), Object.getPrototypeOf(Object.getPrototypeOf(own)) === Object.prototype);
    console.log([{}, 1, Object.create(Console.prototype)].map((value) => value instanceof Console), Console.name);
  `,
};

export default c;
