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
    class Logger extends Console {}
    const logger = new Logger({ write() {} });
    for (const each of [Object.create(made), new Proxy(made, {}), logger, new Proxy(logger, {}), globalThis.console])
      console.log(each instanceof Console, each instanceof Logger);
    try { console.log(null instanceof Console); } catch (error) { console.log(error.message); }
    const { Console: Global } = console;
    const { Writable } = require('node:stream');
    const write = (text, encoding, done) => { console.log(text.trimEnd()); done(); };
    const sink = new Writable({ decodeStrings: false, write });
    const proxied = new Proxy(new Global(sink), {});
    proxied.group('through a proxy');
    proxied.log({ a: 1 });
    proxied.count();
    new console.Console(sink).table([1]);
    console.log([{}, 1, Object.create(Console.prototype)].map((value) => value instanceof Console), Console.name);
  `,
};

export default c;
