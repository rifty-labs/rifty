const fs = require('node:fs');
const vm = require('node:vm');
const util = require('node:util');

const own = Object.getOwnPropertyDescriptor(globalThis, 'SharedArrayBuffer');
console.log(typeof own.value, own.writable, own.configurable, own.enumerable);
console.log(Object.keys(globalThis).includes('SharedArrayBuffer'));

const memory = new SharedArrayBuffer(8, { maxByteLength: 16 });
const words = new Int32Array(memory);
const bytes = new Uint8Array(memory);
console.log(Object.prototype.toString.call(memory), memory.growable, memory instanceof ArrayBuffer);
console.log(util.types.isSharedArrayBuffer(memory), util.types.isArrayBuffer(memory));
console.log(Atomics.add(words, 0, 65), Atomics.notify(words, 0), util.inspect(memory));
console.log(new TextDecoder().decode(bytes.subarray(0, 1)), Buffer.from(memory, 0, 1).toString());
fs.writeFileSync('memory.bin', bytes);
console.log(fs.readFileSync('memory.bin').toString('hex'));
const wasm = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
console.log(wasm.buffer instanceof SharedArrayBuffer);

console.log(
  vm.runInNewContext(`const { value, ...rest } = Object.getOwnPropertyDescriptor(globalThis, 'SharedArrayBuffer');
JSON.stringify([new value(4).byteLength, new SharedArrayBuffer(4) instanceof value, rest])`),
);

// `sleep-sync` and packages like it.
process.on('exit', (code) => console.log('exit', code));
console.log(Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50));
setTimeout(() => console.log('a timer after the sleep'), 1);
