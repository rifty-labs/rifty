import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** JSON that does not parse: the file stands before the parser's words, on every way to it. */
const files: Record<string, string> = {
  'project/package.json': '{}',
  'project/bad.json': '{"a": }\n',
  'project/empty.json': '',
  'project/bom.json': '\uFEFF{"a":}',
  'project/static.mjs': `import './bad.json' with { type: 'json' };`,
  'project/hooks.cjs':
    "require('node:module').registerHooks({ resolve: (s, c, next) => next(s, c), load: (u, c, next) => next(u, c) });",
  'project/ways.cjs': `const type = { with: { type: 'json' } };
const say = (way, file, e) => console.log(way, file, e.name, Object.keys(e).length, e.message, e.stack.startsWith('SyntaxError: ' + e.message));
(async () => {
  for (const file of ['./bad.json', './empty.json', './bom.json']) {
    for (let again = 0; again < 2; again++) try { require(file); } catch (e) { say('require', file, e); }
    for (const url of [file, file + '?x', file + '#h']) await import(url, type).catch((e) => say('import', url, e));
  }
  console.log(Object.keys(require.cache).length);
})();`,
  'project/mended.cjs': `const fs = require('node:fs');
try { require('./bad.json'); } catch (e) { console.log(e.name); }
fs.writeFileSync('bad.json', '{"a":1}');
console.log(require('./bad.json').a);`,
  'project/patched.cjs': `const { parse } = JSON;
JSON.parse = () => { throw new Error('the program’s own'); };
try { require('./bad.json'); } catch (e) { console.log(e.message); }
JSON.parse = parse;`,
  // What a hook gives as JSON: the file's path, or the URL of what is no file.
  'project/given.cjs': `require('node:module').registerHooks({
  resolve: (s, c, next) => (s === 'virt:x' ? { url: s, format: 'json', shortCircuit: true } : next(s, c)),
  load: (u, c, next) => (/virt:x|bad/.test(u) ? { format: 'json', source: '{oops', shortCircuit: true } : next(u, c)),
});
const type = { with: { type: 'json' } };
(async () => {
  for (const s of ['./bad.json', 'virt:x']) {
    try { require(s); } catch (e) { console.log('require', e.message); }
    await import(s, type).catch((e) => console.log('import', e.message));
  }
})();`,
};
const programs = ['bad.json', 'empty.json', 'static.mjs', 'ways.cjs', 'patched.cjs'];
const runs = [
  ...programs.flatMap((p) => [[p], ['-r', './hooks.cjs', p]]),
  ['given.cjs'],
  ['mended.cjs'],
];

export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length,
  setup: { files },
  code: `${RUN_NODE}
(async () => { for (const args of ${JSON.stringify(runs)}) await run(args, { show: (text) => (/^SyntaxError.*/m.exec(text) ? report(text).filter((l) => /SyntaxError|not valid/.test(l)) : clean(text)) }); })();`,
} satisfies ParityCase;
