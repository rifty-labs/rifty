import type { ParityCase } from '../../src/types.ts';

/** A name the module does not export: Node's words, and the place before them, at link time. */
const importers = [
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
      'data.json': '{"a":1}\n',
      'node_modules/pkg/package.json': '{"name":"pkg","main":"i.js"}',
      'node_modules/pkg/i.js': "module.exports = { [String('b')]: 1 };\n",
      ...Object.fromEntries(importers.map((text, i) => [`t${i}.mjs`, text])),
    },
  },
  code: `
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/'));
for (let i = 0; i < ${importers.length}; i++) {
  try {
    await import('./t' + i + '.mjs');
    console.log(i, 'linked');
  } catch (e) {
    console.log(i, e.name, e instanceof SyntaxError, Object.keys(e).join());
    console.log(e.message);
    const head = e.stack.split('\\n    at ')[0].replaceAll(here, '<here>');
    console.log(head);
  }
}
`,
} satisfies ParityCase;
