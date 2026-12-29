import type { ParityCase } from '../../src/types.ts';

/** A name the module does not export: Node's words, and the place before them, at link time. */
const importers = [
  // First: Node's `node:constants` has it when `node:crypto` was loaded before.
  "import 'node:crypto';\nimport { defaultCipherList } from 'node:constants';\n",
  "import { zz } from 'fs';\n",
  "import { zz } from 'node:fs';\n",
  "// a comment\nconst before = 1;\nimport { a, zz as other } from './own.mjs';\n",
  "import { a } from './stars.mjs';\n",
  "import { zz } from './file.cjs';\n",
  "import { a, zz as q } from './file.cjs';\n",
  "import {\n  a,\n  zz,\n} from './file.cjs';\n",
  "import { b } from 'pkg';\n",
  "import { a } from './data.json' with { type: 'json' };\n",
  "export { zz } from './file.cjs';\n",
  "export { zz as y } from './own.mjs';\n",
  "import d from './own.mjs';\n",
  "import d, { a } from './own.mjs';\n",
  "import { zz } from './through.mjs';\n",
  "import './inner.mjs';\n",
  // Names rifty's own objects have and Node's modules do not export.
  "import { TracingChannel } from 'node:diagnostics_channel';\n",
  "import { isWeakRef } from 'node:util/types';\n",
  "import { UV_UDP_REUSEADDR } from 'node:constants';\n",
  "import { Readable, zz } from 'node:stream';\n",
  "import { 'not a name' as n } from './own.mjs';\n",
  // Of several, V8 tells the first by the importer's own names, then a re-export.
  "import { a2 as z, b2 as y } from './own.mjs';\n",
  "import { x1 as B, x2 as a, x3 as _c, x4 as $d, x5 as é } from './own.mjs';\n",
  "import { zz as b, zz as a } from './own.mjs';\n",
  "import def, { zz } from './own.mjs';\n",
  "import zdef, { zz as b } from './own.mjs';\n",
  "import { q as b } from './own.mjs';\nimport { r as ab } from 'node:fs';\n",
  "export { zz as z } from 'node:fs';\nimport { zz as foo } from 'node:fs';\n",
  // `'*'` is a name like another.
  "import { '*' as star } from 'node:fs';\n",
  "import { '*' as star } from './file.cjs';\n",
  "export { '*' as star } from './own.mjs';\n",
  "import { '*' as star } from './star.mjs';\nif (star !== 5) throw new Error(String(star));\n",
  "import { star } from './star-again.mjs';\nif (star !== 5) throw new Error(String(star));\n",
  // The line under the source: 1020 characters at most, none where the name ends on another line.
  "\timport { zz } from 'node:fs';\n",
  `${' '.repeat(2000)}import { zz } from 'node:fs';\n`,
  `${' '.repeat(1010)}import { zz } from 'node:fs';\n`,
  "export { zz\n as y } from 'node:fs';\n",
  "export { zz\n as y } from './file.cjs';\n",
  "import { zz } from 'node:fs';\n//# sourceURL=foo.js\n",
  // The advice for CommonJS: where the module asked for has that dependency itself.
  "import './deep.mjs';\n",
  "import x from './file.cjs';\nimport './deep.mjs';\n",
  "import { zz } from './file.cts';\n",
  "import './loaded.cts';\nimport { zz } from './loaded.cts';\n",
  // In a cycle: the import or re-export where the name ends, not who asked through it.
  "import './cycle-reexport.mjs';\n",
  "import './cycle-import.mjs';\n",
  "import './cycle-cjs.mjs';\nimport './file.cjs';\n",
  "import './cycle-star.mjs';\n",
  // JSON is read before anything runs.
  "import './side.mjs';\nexport * from './bad.json' with { type: 'json' };\n",
  "import './side.mjs';\nimport { zz } from './bad.json' with { type: 'json' };\n",
  "import './side.mjs';\nimport d from './bad.json' with { type: 'json' };\n",
  "import './side.mjs';\nimport './bad.json' with { type: 'json' };\n",
];

export default {
  kind: 'esm',
  setup: {
    files: {
      'own.mjs': 'export const a = 1;\n',
      'own2.mjs': 'export const a = 2;\n',
      'stars.mjs': "export * from './own.mjs';\nexport * from './own2.mjs';\n",
      'through.mjs': "export { zz } from './own.mjs';\n",
      'inner.mjs': "import { deep } from './own.mjs';\n",
      'file.cjs': 'exports.a = 1;\n',
      'file.cts': 'exports.a = 1 as number;\n',
      'loaded.cts': 'exports.a = 1 as number;\n',
      'cycle-reexport.mjs':
        "export { xx as zz } from './own.mjs';\nimport './asks-reexport.mjs';\n",
      'asks-reexport.mjs': "import { zz } from './cycle-reexport.mjs';\n",
      'cycle-import.mjs':
        "import { xx as own } from './own.mjs';\nexport { own as zz };\nimport './asks-import.mjs';\n",
      'asks-import.mjs': "export { zz as again } from './cycle-import.mjs';\n",
      'cycle-cjs.mjs': "export { zz } from './file.cjs';\nimport './asks-cjs.mjs';\n",
      'asks-cjs.mjs': "import { zz } from './cycle-cjs.mjs';\n",
      'cycle-star.mjs': "export * from './own.mjs';\nimport './asks-star.mjs';\n",
      'asks-star.mjs': "import { zz } from './cycle-star.mjs';\n",
      'star.mjs': "const five = 5;\nexport { five as '*' };\n",
      'star-again.mjs': "export { '*' as star } from './star.mjs';\n",
      'deep.mjs': "import { zz } from './file.cjs';\n",
      'side.mjs': "console.log('ran');\n",
      'bad.json': '{bad',
      'required.mjs': "import { zz } from './file.cjs';\n",
      'mapped.mjs': "import { zz } from './file.cjs';\n",
      'hooked.mjs': "import { zz } from './file.cjs';\n",
      'hooked-own.mjs': "import { zz } from './own.mjs';\n",
      'data.json': '{"a":1}\n',
      'node_modules/pkg/package.json': '{"name":"pkg","main":"i.js"}',
      'node_modules/pkg/i.js': "module.exports = { [String('b')]: 1 };\n",
      ...Object.fromEntries(importers.map((text, i) => [`t${i}.mjs`, text])),
    },
  },
  code: `
import { createRequire, setSourceMapsSupport } from 'node:module';
import { fileURLToPath } from 'node:url';
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/'));
const show = (text) => console.log(
  text.replaceAll(here, '<here>').replaceAll(fileURLToPath(here), '<here>')
    .replace(/ {60,}/g, (run) => '<' + run.length + '>'),
);
const head = (e) => e.stack.split('\\n    at ')[0];
await import('./loaded.cts');
for (let i = 0; i < ${importers.length}; i++) {
  try {
    await import('./t' + i + '.mjs');
    console.log(i, 'linked');
  } catch (e) {
    console.log(i, e.name, e instanceof SyntaxError, Object.keys(e).join());
    show(e.message);
    show(head(e));
  }
}
try {
  createRequire(import.meta.url)('./required.mjs');
} catch (e) {
  show('require ' + head(e));
}
setSourceMapsSupport(true);
await import('./mapped.mjs').catch((e) => show('mapped ' + head(e)));
setSourceMapsSupport(false);
const prepare = Error.prepareStackTrace;
Error.prepareStackTrace = () => 'CUSTOM\\n    at first\\n    at second';
await import('./hooked.mjs').catch((e) => show('hooked ' + e.stack));
await import('./hooked-own.mjs').catch((e) => show('hooked ' + e.stack));
Error.prepareStackTrace = prepare;
`,
} satisfies ParityCase;
