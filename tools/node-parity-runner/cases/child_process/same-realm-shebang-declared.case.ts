/**
 * What a same-realm `node` child does unlike Node, with a `#!` line as without: each program twice,
 * `#!…` and `//…` in its place (same lines and columns).
 */
import type { ParityCase } from '../../src/types.ts';

const PROGRAMS: Record<string, string> = {
  'stack.js': `
  const e = new Error('boom');
  console.log(e.stack.split('\\n')[0], '|', e.stack.split('\\n')[1].trim().replace(/\\(.*\\//, '('));
  null.f;
`,
  'syntax.js': 'const a = 1;\n  let b = ;\n',
  'globals.js':
    'console.log(typeof module, typeof exports, typeof __filename, typeof __dirname, typeof require.main);\n',
  'script.mjs': 'console.log(typeof require, typeof module, this === undefined);\n',
  'type-module/script.js': 'console.log(typeof require, typeof module, this === undefined);\n',
  'import.mjs': `import { sep } from 'node:path';\nconsole.log(sep);\n`,
  'export.mjs': 'export const a = 1;\nconsole.log(a);\n',
  'meta.mjs': 'console.log(typeof import.meta.url);\n',
  'await.mjs': `await null;\nconsole.log('awaited');\n`,
  'require.js': `try {\n  console.log(require('./lib.js'));\n} catch (e) {\n  console.log(String(e));\n}\n`,
  'data.json': '[1]\n',
};
const twins = (line: string) =>
  Object.entries(PROGRAMS).flatMap(([name, body]) => {
    const [, dir = '', base] = /^(.*\/)?([^/]+)$/.exec(name) as string[];
    return [
      [`${dir}sb-${base}`, `#!${line}\n${body}`],
      [`${dir}cm-${base}`, `//${line}\n${body}`],
    ];
  });
const FILES = Object.fromEntries(twins('/usr/bin/env node'));

const MODULE_FAULTS: Record<string, string> = {
  import: 'Cannot use import statement outside a module',
  export: "Unexpected token 'export'",
  meta: "Cannot use 'import.meta' outside a module",
  await: 'await is only valid in async functions and the top level bodies of modules',
};
// Declared, Node's side: the same-realm child compiles its file as a function body in a function
// (backlog runtime-js/same-realm-child-entry-wrapper): 4 lines down, frame `anonymous`, no report
// head (`file:line`, source, caret), no module scope; an ES module is that body too (backlog
// runtime-js/same-realm-child-es-module-entry), a JSON entry too; `require` of a file is a loud
// refusal (backlog runtime-js/same-realm-child-process-object-shape).
const declared = (line: string): string => {
  const [, name, program] = /^(\S*?(?:sb|cm)-([a-z-]+)\.(?:m?js|json)) -> /.exec(line) ?? [];
  if (name === undefined) return line;
  const fault = MODULE_FAULTS[program as string];
  if (fault !== undefined) return `${name} -> 1 "" ["SyntaxError: ${fault}"] -`;
  if (program === 'data') return `${name} -> 0 "" [] -`;
  if (program === 'require')
    return line.replace(
      '"lib\\n"',
      '"NotImplementedError: Not implemented: child_process.same-realm.require (same-realm child cannot require non-builtin ./lib.js)\\n"',
    );
  if (program === 'globals')
    return line.replace('object object string string object', Array(5).fill('undefined').join(' '));
  if (program === 'script')
    return line.replace('"undefined undefined true\\n"', '"function undefined false\\n"');
  return line
    .replace(/\[".*:\d+",".*?",".*?",(".*")\]/, '[$1]')
    .replace(/wrapSafe \(node:internal loader:\d+:\d+$/, '-')
    .replaceAll('Object.<anonymous>', 'anonymous')
    .replace(
      /(-(?:stack|syntax)\.js:)(\d+)(:\d+)/g,
      (_, file, row, col) => `${file}${Number(row) + 4}${col}`,
    );
};

const c: ParityCase = {
  nodeDeclared: (stdout) => stdout.split('\n').map(declared).join('\n'),
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  drainCapMs: 20000,
  setup: {
    files: {
      ...Object.fromEntries(Object.entries(FILES).map(([name, text]) => [`project/${name}`, text])),
      'project/type-module/package.json': '{"type":"module"}\n',
      'project/lib.js': `module.exports = 'lib';\n`,
    },
  },
  code: `
    const cp = require('node:child_process');
    const names = ${JSON.stringify(Object.keys(FILES))};
    // Exit status, output, the report above the first frame and that frame if it is the program's.
    const said = (e, out, err) => {
      const lines = String(err).split('\\n');
      const at = lines.findIndex((line) => /^\\s+at /.test(line));
      const head = (at < 0 ? lines : lines.slice(0, at)).filter(Boolean).map((line) => line.replace(/^\\/.*\\//, ''));
      const frame = at < 0 ? '' : /^\\s+at (.*?) ?\\(?\\/.*\\/([^/]+:\\d+:\\d+)\\)?$/.exec(lines[at]);
      return (e ? e.code : 0) + ' ' + JSON.stringify(out) + ' ' + JSON.stringify(head) + ' ' + (frame ? frame[1] + ' ' + frame[2] : '-');
    };
    (async () => {
      for (const name of names)
        console.log(name, '->', await new Promise((done) => cp.execFile('node', [name], (e, out, err) => done(said(e, out, err)))));
    })();
  `,
};

export default c;
