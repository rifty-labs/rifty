import type { ParityCase } from '../../src/types.ts';

/** `Module._preloadModules`, which ts-node calls for its `--require` list: from the cwd, in order. */
export default {
  setup: {
    files: {
      'project/first.cjs': "globalThis.seen = ['first'];",
      'project/node_modules/hook/index.js': "globalThis.seen.push('hook ' + module.parent.id);",
      'project/lib/preload.cjs': `
const Module = require('module');
const text = (fn) => { try { return fn(); } catch (e) { return [e.code, e.message, e.requireStack]; } };
console.log(JSON.stringify([
  text(() => Module._preloadModules([])),
  text(() => Module._preloadModules(undefined)),
  text(() => Module._preloadModules(['./first.cjs', 'hook', 'node:fs', 'path'])),
  globalThis.seen,
  text(() => Module._preloadModules(['./missing.js'])),
  text(() => Module._preloadModules(['missing'])),
  text(() => Module._preloadModules([1])),
]));
`,
    },
  },
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  code: "require('node:child_process').spawn(process.execPath, ['lib/preload.cjs'], { stdio: 'inherit' });",
} satisfies ParityCase;
