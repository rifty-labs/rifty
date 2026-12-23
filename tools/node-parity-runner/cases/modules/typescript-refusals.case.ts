import type { ParityCase } from '../../src/types.ts';

/** What Node's stripping refuses, by name: the errors, their stacks, `node_modules`, `.tsx`. */
const c: ParityCase = {
  kind: 'cjs',
  setup: {
    files: {
      'enum.ts': 'const before: number = 1;\nenum Color { Red }\nconsole.log(Color.Red);\n',
      'const-enum.ts': 'const enum Color { Red }\nconsole.log(Color.Red);\n',
      'namespace.ts': 'namespace N { export const a = 1; }\nconsole.log(N.a);\n',
      'declared.ts':
        'declare namespace N { const a: number; }\ndeclare enum E { A }\nmodule.exports = 1;\n',
      'property.ts': 'class A { constructor(private x: number) {} }\nnew A(1);\n',
      'import-equals.ts': "import fs = require('node:fs');\nconsole.log(typeof fs);\n",
      'export-equals.ts': 'const a = 1;\nexport = a;\n',
      'cast.ts': 'const a = <number>1;\nconsole.log(a);\n',
      'bad.ts': 'const a: = 1;\n',
      'decorator.ts': 'const d = (v: unknown) => v;\n@d class A {}\n',
      'm/package.json': '{ "type": "module" }',
      'm/enum.ts': 'enum Color { Red }\n',
      'm/enum.mts': 'enum Color { Red }\n',
      'm/enum.cts': 'enum Color { Red }\n',
      'm/view.tsx': 'export const v: number = 1;\n',
      'view.tsx': 'module.exports = 1;\n',
      'typed.tsx': 'const v: number = 1;\n',
      'node_modules/pkg/package.json': '{ "name": "pkg", "main": "index.ts" }',
      'node_modules/pkg/index.ts': 'module.exports = 1 as number;\n',
      'node_modules/pkg/plain.ts': 'module.exports = 1;\n',
      'node_modules/pkg/e.mts': 'export const e = 1;\n',
    },
  },
  code: `
const { pathToFileURL } = require('node:url');
const text = (value) => String(value).replaceAll(pathToFileURL(__dirname).href, '<url>').replaceAll(__dirname, '<dir>');
const report = (label, e) => {
  console.log(label, e.name, e.code, Object.keys(e).join(), e instanceof SyntaxError);
  console.log(text(e.message));
  // This realm has no stack hook, so no ' [CODE]' in the header: typescript-programs has it.
  console.log(text(e.stack).split('\\n    at ')[0].replace(' [' + e.code + ']', ''));
};
const ids = ['enum', 'const-enum', 'namespace', 'declared', 'property', 'import-equals', 'export-equals', 'cast', 'bad']
  .map((name) => './' + name + '.ts')
  .concat('./m/enum.ts', './m/enum.mts', './m/enum.cts', 'pkg', 'pkg/plain.ts', 'pkg/e.mts');
(async () => {
  for (const id of ids) {
    try { console.log(id, require(id)); } catch (e) { report('require ' + id, e); }
    try { console.log(id, Object.keys(await import(id === 'pkg' ? 'pkg/index.ts' : id)).join()); } catch (e) { report('import ' + id, e); }
  }
  console.log(text(require.resolve('pkg')));
  console.log(require('./view.tsx'));
  for (const id of ['./view.tsx', './m/view.tsx']) {
    try { await import(id); console.log('loaded'); } catch (e) { console.log(id, e.name, e.code, text(e.message)); }
  }
  for (const id of ['./typed.tsx', './m/view.tsx', './decorator.ts']) {
    try { require(id); console.log('loaded'); } catch { console.log('refused', id); }
  }
})();
`,
};

export default c;
