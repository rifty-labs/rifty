import type { ParityCase } from '../../src/types.ts';

/**
 * The ways a graph fails before it runs: which of two failures is told, and that nothing ran. Those
 * told otherwise than in Node by themselves: backlog `runtime-js/esm-loader-node-divergences`.
 */
const failing: Readonly<Record<string, string>> = {
  absent: "import './absent.mjs';",
  package: "import 'absent-package';",
  hidden: "import 'pkg/hidden';",
  extension: "import './file.unknown';",
  syntax: "import './syntax.mjs';",
  early: "import './early.mjs';",
  json: "import './bad.json' with { type: 'json' };",
  esmName: "import { zz } from './own.mjs';",
  cjsName: "import { zz as y } from './file.cjs';",
  jsonName: "import { zz as x } from './good.json' with { type: 'json' };",
  builtinName: "import { zz as w } from 'node:fs';",
  ambiguous: "import { a as v } from './stars.mjs';",
  reexport: "export { zz as u } from './own.mjs';",
};
const kinds = Object.keys(failing);
const files: Record<string, string> = {
  'own.mjs': 'export const a = 1;\n',
  'own2.mjs': 'export const a = 2;\n',
  'stars.mjs': "export * from './own.mjs';\nexport * from './own2.mjs';\n",
  'file.cjs': "console.log('ran cjs');\nexports.a = 1;\n",
  'side.mjs': "console.log('ran');\n",
  'syntax.mjs': 'const = 1;\n',
  'early.mjs': 'const a = 1; const a = 2;\n',
  'bad.json': '{bad',
  'good.json': '{"a":1}\n',
  'file.unknown': 'x',
  'pkg-dir/index.mjs': '',
  'node_modules/pkg/package.json': '{"name":"pkg","exports":{".":"./i.mjs"}}',
  'node_modules/pkg/i.mjs': '',
};
for (const kind of kinds) files[`deep/${kind}.mjs`] = `import '../only-${kind}.mjs';\n`;
for (const kind of kinds) files[`only-${kind}.mjs`] = `${failing[kind]}\n`;
for (const one of kinds)
  for (const two of kinds) {
    if (one === two) continue;
    files[`${one}-${two}.mjs`] = `import './side.mjs';\n${failing[one]}\n${failing[two]}\n`;
    files[`child-${one}-${two}.mjs`] =
      `import './side.mjs';\nimport './only-${one}.mjs';\n${failing[two]}\n`;
    files[`children-${one}-${two}.mjs`] =
      `import './side.mjs';\nimport './only-${one}.mjs';\nimport './only-${two}.mjs';\n`;
    files[`deep-${one}-${two}.mjs`] =
      `import './side.mjs';\nimport './deep/${one}.mjs';\nimport './only-${two}.mjs';\n`;
    files[`required-${one}-${two}.mjs`] =
      `import './side.mjs';\nimport './deep/required-${one}.mjs';\n${failing[two]}\n`;
  }
for (const kind of kinds)
  files[`deep/required-${kind}.mjs`] = `${failing[kind]}\n`.replace("'./", "'../");

export default {
  kind: 'esm',
  setup: { files },
  code: `
import { createRequire } from 'node:module';
const kinds = ${JSON.stringify(kinds)};
// A failed parse is \`SYNTAX_ERROR\` with acorn's words here (backlog \`runtime-js/module-compile-error-node-syntax-error\`).
const told = (e) => /Unexpected token|already been declared/.exec(e.message)?.[0] ?? (e.code ?? '') + ' ' + e.message.split('\\n')[0].replace(/'[^']*\\//g, "'").replace(/\\/\\S*\\//g, '');
for (const kind of kinds) await import('./only-' + kind + '.mjs').then(() => console.log(kind, 'linked'), (e) => console.log(kind, told(e)));
for (const shape of ['', 'child-', 'children-', 'deep-'])
  for (const one of kinds)
    for (const two of kinds)
      if (one !== two)
        await import('./' + shape + one + '-' + two + '.mjs').then(
          () => console.log(shape, one, two, 'linked'),
          (e) => console.log(shape, one, two, told(e)),
        );
const require = createRequire(import.meta.url);
for (const one of kinds)
  for (const two of kinds) {
    if (one === two) continue;
    try {
      require('./required-' + one + '-' + two + '.mjs');
      console.log('required', one, two, 'linked');
    } catch (e) {
      console.log('required', one, two, told(e));
    }
  }
`,
} satisfies ParityCase;
