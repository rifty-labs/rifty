import type { ParityCase } from '../../src/types.ts';

const lib = `export const f = () => { throw new Error('f'); }, id = (value) => value, nothing = null;
export let unset;`;
const use = (body: string) => `import { f, id, nothing, unset } from './lib.mjs'; ${body}`;

/** Each throws, or exports `error`, where the loader's rewrite of the module stands beside the frame. */
const modules: Record<string, string> = {
  'call, comment': use('f /* ( */ ()'),
  'call, next line': use('f\n  ()'),
  'call, line comment': use('f // (\n  /* ( */ ()'),
  'call, optional': use('f /* c */ ?.()'),
  'call, in parentheses': use('(f /* c */ ) ()'),
  'call, in arguments': use('id\n(\n f())'),
  'call, awaited': use("await id\n(1); await 0; throw new Error('after')"),
  'behind a call': use("id /* c */ (1); throw new Error('after')"),
  'behind a call, next line': use("id\n(1); throw new Error('after')"),
  tag: use('f\n`x`'),
  'separator in an export name':
    "const x = 1; export { x as 'a\\u2028b' }; throw new Error('here')",
  'separator in an import name': "import { 'a\\u2028' as x } from './names.mjs'; x.y.z",
  'separator in a specifier': "import './a\\u2028b.mjs'; throw new Error('here')",
  'default async, comment': "export default async /* c */ function () {} throw new Error('here')",
  'default generator, comment': "export default function /* c */ * () {} throw new Error('here')",
  'default, line comment': "export default function // (\n  () {} throw new Error('here')",
  'separator in what for await reads':
    "for await (const c of 'a\\u2028b') {} throw new Error('here')",
  'separator in eval text': "eval(\"void import('node:fs');\\u2029\"); throw new Error('here')",
  'CR and LF apart in an import': "import /*\r \n */ 'node:fs'; throw new Error('here')",
  'CR and LF apart at an export':
    "const one = 1;\rexport\nconst two = new Error('here'); throw two",
  'hashbang, CR': "#!/usr/bin/env node\rthrow new Error('here')",
  'hashbang, separator': "#!/usr/bin/env node\u2028throw new Error('here')",
  'class first': 'export class A extends 1 {}',
  'class first, static field':
    "export class A { static error = (() => { throw new Error('field'); })(); }",
  'class extends an unset import': use('\nexport default class extends unset {}'),
  'export first': "export const error = new Error('here');",
  'function first':
    "export function make() { return new Error('here'); } export const error = make();",
  // The reader's frame alone: Node's exports are no functions.
  cycle: "import './cycle-reader.mjs'; export const value = 1;",
  'cycle, default': "import './cycle-heir.mjs'; export default class Base {}",
  'cycle, two re-exports': "import './cycle-far.mjs'; export const value = 1;",
};

export default {
  code: "import('./project/main.mjs');",
  setup: {
    files: {
      'project/main.mjs': String.raw`import hook from './hook.cjs';
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
const own = (text) => text.includes(here) && !text.includes('main.mjs');
for (const [index, name] of ${JSON.stringify(Object.keys(modules))}.entries()) {
  let error;
  try { ({ error } = await import('./' + index + '.mjs')); } catch (thrown) { error = thrown; }
  // Half of them by a hook of the guest's, which gets the start of the function too.
  const text = index % 2 === 0
    ? String(error?.stack).split('\n').filter(own).map((l) => l.trim())
    : hook.sites(error).filter((s) => own(String(s.getFileName()))).map((s) =>
        [s, s.getFunctionName(), s.getEnclosingLineNumber(), s.getEnclosingColumnNumber()].join());
  console.log(name + ':', text.join(' | ').replaceAll(here, '') || error);
}
`,
      'project/hook.cjs': `exports.sites = (error) => {
  const before = Error.prepareStackTrace;
  Error.prepareStackTrace = (_, sites) => sites;
  try { return error?.stack ?? []; } finally { Error.prepareStackTrace = before; }
};`,
      'project/lib.mjs': lib,
      'project/names.mjs': "const x = {}; export { x as 'a\\u2028' };",
      'project/a\u2028b.mjs': 'export {};',
      ...Object.fromEntries(
        Object.values(modules).map((text, index) => [`project/${index}.mjs`, text]),
      ),
      ...cycleReaders(),
    },
  },
} satisfies ParityCase;

function cycleReaders(): Record<string, string> {
  const at = (name: string) => `./${Object.keys(modules).indexOf(name)}.mjs`;
  return {
    'project/cycle-reader.mjs': `import { value } from '${at('cycle')}';\nexport const x = value;`,
    'project/cycle-heir.mjs': `import Base from '${at('cycle, default')}';\nexport class Heir extends Base {}`,
    'project/cycle-far.mjs': `import { far } from './cycle-names.mjs';\nfar;`,
    'project/cycle-names.mjs': `export { value as far } from '${at('cycle, two re-exports')}'; export * from '${at('cycle, two re-exports')}';`,
  };
}
