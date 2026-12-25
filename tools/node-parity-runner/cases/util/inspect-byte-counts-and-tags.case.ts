import type { ParityCase } from '../../src/types.ts';

/** Fractional and negative byte counts, and a function or promise with a tag of its own. */
const c: ParityCase = {
  code: `
    const { inspect, types } = require('node:util');
    for (const maxArrayLength of [-1, -0.5, 1.5, NaN, '2', null, 2 ** 40, -Infinity]) {
      try { console.log(inspect(new Uint8Array([1, 2, 255, 0]).buffer, { maxArrayLength })); }
      catch (error) { console.log(error.name, error.code, error.message, Object.keys(error)); }
    }
    const buffer = require('node:buffer');
    for (const max of [1.5, 0.5, 0, Infinity]) {
      buffer.INSPECT_MAX_BYTES = max;
      console.log(buffer.Buffer.from('abcd'));
    }
    for (const max of [{}, [], () => 1, 'a', null, undefined, 1n, Symbol('s'), Object.create(null)]) {
      try { buffer.INSPECT_MAX_BYTES = max; } catch (error) { console.log(error.code, error.message); }
    }
    buffer.INSPECT_MAX_BYTES = 50;
    const { Buffer: B, isUtf8 } = buffer;
    for (const run of [() => B.copyBytesFrom({}), () => B.copyBytesFrom(new Uint8Array(1), {}), () => isUtf8([]),
      () => B.alloc(8).readIntBE({}, 2), () => B.alloc(8).readIntBE(0, "it's")]) {
      try { run(); } catch (error) { console.log(error.code, error.message); }
    }
    const tagged = (value) => Object.defineProperty(value, Symbol.toStringTag, { value: 'Task', configurable: true });
    const values = [async function run() {}, function* gen() {}, async function* both() {}, async () => 1, class K {}, () => 1];
    for (const value of values) {
      console.log(inspect(tagged(value)), types.isAsyncFunction(value), types.isGeneratorFunction(value));
    }
    console.log(inspect(tagged((function* g() {})())), types.isGeneratorObject(tagged((function* g() {})())));
    console.log(types.isPromise(tagged(Promise.resolve())), types.isMapIterator(tagged(new Map().keys())));
    for (const value of [Promise.prototype, Object.getPrototypeOf(async () => 1), Object.getPrototypeOf(new Map().keys()),
      Object.getPrototypeOf(function* () {}), Object.getPrototypeOf(function* () {}).prototype]) {
      console.log(types.isPromise(value), types.isAsyncFunction(value), types.isMapIterator(value),
        types.isGeneratorFunction(value), types.isGeneratorObject(value));
    }
  `,
};

export default c;
