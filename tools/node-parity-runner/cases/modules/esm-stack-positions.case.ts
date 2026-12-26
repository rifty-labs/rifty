import type { ParityCase } from '../../src/types.ts';

const lib = `export function boom() { throw new Error('boom'); }
export class Thrower {
  constructor(quiet) { if (!quiet) throw new Error('constructor'); }
  run() { return new Error('run'); }
  static make() { return (() => new Error('make'))(); }
}
export const tag = () => { throw new Error('tag'); };
export default () => {
  throw new Error('default');
};
`;

/**
 * Stacks of ES modules: line, column, file URL and function name of every frame in the program's files.
 * Cut: Node's `at async` of the `import()` a module body threw in (compat modules.md "ESM stack positions").
 */
export default {
  code: "import('./project/main.mjs');",
  setup: {
    files: {
      'project/main.mjs': String.raw`import {
  boom,
  Thrower,
  tag,
} from './lib.mjs'; import fallback, * as all from './copy.mjs'; const first = new Error('line 5');
import { fileURLToPath } from 'node:url';
export * from './lib.mjs';
export {
  boom as again,
} from './lib.mjs';
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/'));
const own = (error) => String(error.stack).split('\n').filter((l) => l.includes('/project/'))
  .map((l) => l.trim().replaceAll(here, '<R>').replaceAll(fileURLToPath(here), '<P>')).join(' | ');
const show = (label, run) => { try { const e = run(); console.log(label, own(e)); } catch (e) { console.log(label, own(e)); } };
show('beside imports', () => first);
show('imported', () => boom()); show('imported, spaced', () => boom  (1));
show('imported in an expression', () => [1, boom(boom)].length + boom());
show('namespace', () => all.boom()); show('default', () => fallback());
show('tag', () => tag${'`x`'}); show('new', () => new Thrower());
show('method', () => new Thrower(true).run()); show('static', () => Thrower.make());
show('optional', () => boom?.());
show('shorthand', () => { const o = { boom }; return o.boom(); });
export default function () { return new Error('default'); }
export const made = new Error('exported'), arrow = () => new Error('arrow'); show('made', () => made); show('arrow', () => arrow());
export class Kept { static at = new Error('field'); #p() { return new Error('private'); } p() { return this.#p(); } }
show('field', () => Kept.at); show('private', () => new Kept().p());
export let later = 1; export function named() { return new Error('named'); } show('named', () => named());
[1].forEach(function () { show('nameless', () => new Error('nameless')); });
show('sort', () => { let e; [2, 1].sort(() => { e ??= new Error('sort'); return 0; }); return e; });
show('undefined', () => boom.nothing.here); show('no function', () => later());
await null;
show('after await', () => new Error('after')); show('in one line', () => boom(await_()));
function await_() { return 1; }
const held = await import('./lib.mjs'); show('dynamic', () => held.boom());
async function step(n) { await null; if (n === 0) throw new Error('async'); await step(n - 1); }
await step(2).catch((e) => console.log('async', own(e)));
await (async () => { await 0; boom(await 1, await 2); })().catch((e) => console.log('awaited arguments', own(e)));
for await (const x of (async function* () { yield 1; throw new Error('generator'); })().map?.((v) => v) ?? [new Error('loop')]) console.log('for await', own(x));
await import('./throws.mjs').catch((e) => console.log('module body', own(e).split(' | at async ')[0]));
await import('./common.cjs').then((m) => { show('commonjs', () => m.default()); show('commonjs, line 1', () => m.default.one()); });
const text = "import x from 'node:fs';\u2028export const y = 1;"; show('after a line separator in a string', () => new Error(text.length));
console.log('stack kept', own(new Error('x')));
export { fallback as default2 };
`,
      'project/lib.mjs': lib,
      'project/copy.mjs': lib,
      'project/throws.mjs': `#!/usr/bin/env node
import { boom } from './lib.mjs';

export const one = 1;
  boom();
`,
      'project/common.cjs': `module.exports = () => new Error('cjs'); module.exports.one = function () { return [0].map(() => new Error('one'))[0]; };
`,
    },
  },
} satisfies ParityCase;
