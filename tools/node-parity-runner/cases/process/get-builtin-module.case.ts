import type { ParityCase } from '../../src/types.ts';

/** `process.getBuiltinModule(id)` is `require(id)` of a builtin; `process.constructor` is a plain function. */
const PROGRAM = `
const show = (name, run) => { try { console.log(name, run()); } catch (e) { console.log(name, e.name, e.code, e.message); } };
const { getBuiltinModule } = process;
const { value, ...flags } = Object.getOwnPropertyDescriptor(process, 'getBuiltinModule');
console.log(value.name, value.length, flags);
for (const id of ['fs', 'node:fs', 'fs/promises', 'module', 'child_process', 'node:process', 'worker_threads', 'vm', 'util']) {
  console.log(id, getBuiltinModule(id) === require(id));
}
for (const id of ['node:nope', 'nope', 'test', 'internal/util', '', './fs']) console.log(JSON.stringify(id), getBuiltinModule(id));
show('number', () => getBuiltinModule(1));
show('nothing', () => getBuiltinModule());
const load = getBuiltinModule('module').createRequire(__filename);
console.log(load('./dep.cjs'), load('node:fs') === getBuiltinModule('fs'));

const { constructor } = process;
console.log(constructor.name, constructor.length, process instanceof constructor, Object.getPrototypeOf(constructor) === Function.prototype);
const own = {};
console.log(constructor.call(own) === own, Object.getPrototypeOf(new constructor()) === constructor.prototype);
const described = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(process), 'constructor');
console.log(described.value === constructor, described.writable, described.enumerable, described.configurable);
// jest-util's createProcessObject.
const proto = Object.getPrototypeOf(process);
const copy = Object.create(proto);
proto.constructor.call(copy);
console.log(copy instanceof require('events'));
// No hook sees it.
const Module = require('module');
Module.registerHooks({ resolve(name, context, next) { console.log('resolve', name); return next(name, context); } });
console.log(getBuiltinModule('os') === require('os'));
`;

export default {
  setup: {
    files: { 'project/main.cjs': PROGRAM, 'project/dep.cjs': "module.exports = 'dep';" },
  },
  cwd: '/project',
  code: `
const child = require('node:child_process').spawn('node', ['main.cjs'], { stdio: 'inherit' });
child.on('close', (code) => console.log('exit', code));
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
} satisfies ParityCase;
