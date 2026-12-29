// Node's `SharedArrayBuffer` in the realm that runs it, then in its `fork` (no `vm`: the
// frontend-build set leaves it out). Each realm writes `<realm>.txt` beside the file.
const { fork } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const util = require('node:util');

const realm = process.argv[2] ?? 'owner';
const lines = [typeof SharedArrayBuffer];
try {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'SharedArrayBuffer');
  lines.push(`${typeof own?.value} ${own?.writable} ${own?.configurable} ${own?.enumerable}`);
  const memory = new SharedArrayBuffer(8, { maxByteLength: 16 });
  const words = new Int32Array(memory);
  lines.push(
    `${Object.prototype.toString.call(memory)} ${memory.growable} ${memory instanceof ArrayBuffer}`,
  );
  lines.push(`${util.types.isSharedArrayBuffer(memory)} ${util.types.isArrayBuffer(memory)}`);
  lines.push(`${Atomics.add(words, 0, 65)} ${Atomics.notify(words, 0)} ${util.inspect(memory)}`);
  lines.push(Buffer.from(memory, 0, 1).toString());
  const wasm = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  lines.push(String(wasm.buffer instanceof SharedArrayBuffer));
  // `sleep-sync` and packages like it.
  lines.push(Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20));
} catch (error) {
  lines.push(`${error.name}: ${error.message}`);
}
writeFileSync(join(__dirname, `${realm}.txt`), lines.join('\n'));
if (realm === 'owner') {
  const child = fork(__filename, ['child'], { silent: true });
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  child.on('close', (code) => {
    process.exitCode = code;
  });
}
