/**
 * `gc` as V8 gives it: with `--expose-gc` on the line, in `NODE_OPTIONS` or in `execArgv`, or in the contexts made
 * after `v8.setFlagsFromString`. A call collects before it returns, and only what is let go: jest's leak
 * detector and the leak tests of hono and jotai.
 */
import type { ParityCase } from '../../src/types.ts';

const flags = String.raw`
const v8 = require('node:v8');
const vm = require('node:vm');
const turn = () => new Promise((done) => setTimeout(done, 5));
const old = vm.createContext({});
const has = (context) => vm.runInContext('typeof gc', context);
console.log(typeof gc, has(old), has(vm.createContext({})));
console.log(v8.setFlagsFromString('--expose-gc'), typeof gc, has(old));
const context = vm.createContext({});
console.log(has(context), 'gc' in context, Object.keys(context), vm.runInContext('const { value, ...own } = Object.getOwnPropertyDescriptor(globalThis, "gc"); JSON.stringify(own)', context));
console.log(vm.runInContext('gc', vm.createContext({ gc: 'mine' })), typeof vm.createContext(vm.constants.DONT_CONTEXTIFY).gc);
const collect = vm.runInNewContext('gc');
console.log(collect.name, collect.length, collect(), collect(true), collect({ type: 'minor' }), collect({ type: 'major', execution: 'sync' }));
(async () => {
  console.log(await collect({ execution: 'async' }));
  let gone = 0, here = 0, later = 0, told = 0;
  const registry = new FinalizationRegistry(() => { told++; });
  for (let i = 0; i < 20; i++) {
    const box = [{ cycle: null }, { kept: 1 }, { asked: 1 }];
    box[0].cycle = box[0];
    const [free, kept, asked] = box.map((one) => new WeakRef(one));
    registry.register(box[0], 0);
    await turn();
    box[0] = undefined;
    collect();
    if (free.deref() === undefined) gone++;
    if (kept.deref() === box[1]) here++;
    await turn();
    box[2] = undefined;
    await collect({ execution: 'async' });
    if (asked.deref() === undefined) later++;
  }
  const seen = [{}], ref = new WeakRef(seen[0]);
  await turn();
  seen.length = 0;
  const snapshot = v8.getHeapSnapshot();
  console.log(v8.getHeapSnapshot.length, snapshot instanceof require('node:stream').Readable, ref.deref());
  for (const options of [1, null, [], { exposeInternals: 1 }, { exposeNumericValues: 'a' }]) try { v8.getHeapSnapshot(options); } catch (e) { console.log(e.code, e.message); }
  console.log('let go', gone, 'held', here, 'async', later, 'told', told > 0);
  v8.setFlagsFromString('--no-expose_gc');
  console.log(has(vm.createContext({})), typeof gc);
  for (const flags of ['expose-gc', '--expose_gc', '--no-compilation-cache --expose-gc', '--max-old-space-size=4096 --no-opt', '--expose-gc -- --no-expose-gc', ''])
    { v8.setFlagsFromString('--noexpose-gc'); console.log(JSON.stringify(flags), v8.setFlagsFromString(flags), has(vm.createContext({}))); }
  for (const flags of [undefined, 1]) try { v8.setFlagsFromString(flags); } catch (e) { console.log(e.code, e.message); }
})();
`;
const line = String.raw`
const { value, ...own } = Object.getOwnPropertyDescriptor(globalThis, 'gc') ?? {};
console.log(process.execArgv.join(), typeof gc, JSON.stringify(own), typeof require('node:vm').runInNewContext('typeof gc === "undefined" ? undefined : gc'));
const box = [{}], ref = new WeakRef(box[0]);
setTimeout(() => {
  box.length = 0; globalThis.gc?.(); console.log(ref.deref() === undefined);
}, 5);
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 4,
  setup: { files: { 'flags.cjs': flags, 'line.cjs': line } },
  code: String.raw`
const { fork } = require('node:child_process');
const run = (file, options) => new Promise((done) => fork(file, [], options).on('close', (code) => { console.log('exit', code); done(); }));
(async () => {
  await run('flags.cjs');
  await run('line.cjs', { execArgv: ['--expose-gc'] });
  await run('line.cjs', { execArgv: ['--expose_gc', '--no-expose-gc'] });
  await run('line.cjs', { env: { ...process.env, NODE_OPTIONS: '--expose-gc' } });
})();
`,
};

export default c;
