import type { ParityCase } from '../../src/types.ts';

// jest-util builds a test file's `process`: a copy with the same prototype, then every
// constructor on the prototype chain called on the copy.
export default {
  stdin: [],
  code: `
    const p = require('node:process');
    const EventEmitter = require('node:events');
    const C = p.constructor;
    const proto = Object.getPrototypeOf(p);
    console.log(C.name, C.length, C.prototype === proto, p instanceof C, p instanceof EventEmitter);
    console.log(Object.getPrototypeOf(C) === Function.prototype, typeof C.errorMonitor);
    console.log(Object.getPrototypeOf(proto) === EventEmitter.prototype);
    console.log(JSON.stringify(Object.getOwnPropertyDescriptor(proto, 'constructor')));
    const bare = {};
    console.log(C() === globalThis, C.call(bare) === bare, new C() instanceof C, Reflect.ownKeys(new C()).length);

    const util = require('node:util');
    console.log(util.inspect(p).slice(0, 9));
    try { require('node:vm').runInContext('1', p) } catch (e) { console.log(e.message) }

    const copy = Object.create(proto);
    for (let from = p; (from = Object.getPrototypeOf(from)); ) from.constructor.call(copy);
    copy.on('hello', (who) => console.log('hello', who, copy.listenerCount('hello'), p.listenerCount('hello')));
    copy.emit('hello', 'copy');

    class Sub extends C {}
    console.log(new Sub() instanceof C, new Sub() instanceof EventEmitter);
  `,
} satisfies ParityCase;
