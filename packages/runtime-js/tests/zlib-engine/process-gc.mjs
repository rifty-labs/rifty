import { performance } from 'node:perf_hooks';
// Real instances, counted before the runtime captures the constructor.
import nodeZlib from 'node:zlib';
const instances = [];
WebAssembly.Instance = new Proxy(WebAssembly.Instance, {
  construct(target, args) {
    const start = performance.now();
    const instance = Reflect.construct(target, args);
    if (instance.exports.zlibVersion) {
      instances.push({
        ms: performance.now() - start,
        size: instance.exports.memory.buffer.byteLength,
        memory: new WeakRef(instance.exports.memory),
      });
    }
    return instance;
  },
});
const { loadBuiltin } = await import('../../src/builtins/index.ts');
const { spawn } = await import('../../src/builtins/child_process.ts');
const { writeFileSync } = await import('../../src/builtins/fs.ts');
await import('../../src/module-loader/loader.ts');
const turn = () => new Promise((resolve) => setImmediate(resolve));
async function abandoned(z) {
  const s = z.createGzip();
  s.on('data', (chunk) => {
    chunk.buffer.owner = s;
  });
  await new Promise((resolve) => s.write('hello', resolve));
  return [new WeakRef(s), new WeakRef(s._handle)];
}
const native = await abandoned(nodeZlib);
const root = await abandoned(loadBuiltin('zlib'));
const counts = [instances.length];
writeFileSync(
  '/child.cjs',
  `
  processes.push(new WeakRef(process));
  if(process.argv[2] === 'gzip') {
    const s = globalThis.stream = require('zlib').createGzip();
    process.on('exit', () => console.log(s.bytesWritten));
    s.write('hello');
  }
`,
);
// A parent may keep its ChildProcess handles: they must not keep the children's state.
globalThis.handles = [];
globalThis.processes = [];
async function run(mode) {
  const child = spawn('node', ['/child.cjs', mode]);
  globalThis.handles.push(child);
  let out = '';
  child.stdout.on('data', (b) => {
    out += b;
  });
  const status = await new Promise((r) => child.on('close', r));
  if (status !== 0 || out !== (mode === 'gzip' ? '5\n' : ''))
    throw Error(`${mode} ${status} ${out}`);
}
await run('empty');
counts.push(instances.length);
for (let i = 0; i < 10; i++) await run('gzip');
counts.push(instances.length);
for (let i = 0; i < 16; i++) {
  await turn();
  globalThis.gc();
}
const alive = (refs) => refs.filter((w) => w.deref()).length;
console.log(
  JSON.stringify({
    native: alive(native),
    root: alive(root),
    counts,
    retained: alive(instances.map((i) => i.memory)),
    processes: [globalThis.processes.length, alive(globalThis.processes)],
    instances,
  }),
);
