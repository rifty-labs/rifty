import type { ParityCase } from '../../src/types.ts';

/** Node runs `.ts`, `.mts` and `.cts` by stripping their types (ADR-0680), each by its format. */
const c: ParityCase = {
  kind: 'cjs',
  setup: {
    files: {
      'cfg.ts': 'export const flag: boolean = true;\n',
      'entry.ts':
        "import { flag } from './cfg.ts';\nimport type { Gone } from './gone.ts';\nconst n: number = 1;\nconsole.log('entry', flag, n as number satisfies number);\nexport {};\n",
      'plain.ts':
        "const n: number = 1;\nconsole.log('plain', n, typeof module, typeof require);\nmodule.exports = { n };\n",
      'a.cts':
        "interface A { x: number }\nconst a: A = { x: 2 };\nconsole.log('cts', a.x, typeof module);\nmodule.exports = a;\n",
      'a.mts':
        "export const m: number = 3;\nconsole.log('mts', typeof module, import.meta.url.endsWith('/a.mts'));\n",
      'bom.ts': "\uFEFFconst b: string = 'bom';\nmodule.exports = b;\n",
      'bang.ts': "#!/usr/bin/env node\nconst b: string = 'bang';\nmodule.exports = b;\n",
      'decl.d.ts': 'export declare const d: number;\n',
      'imp.mjs': "import { flag } from './cfg.ts';\nconsole.log('imp', flag);\n",
      'named.mjs': "import a, { x } from './a.cts';\nconsole.log('named', a, x);\n",
      'named-assign.cts': 'exports.left = 1 as number;\nexports.right = <T,>(t: T): T => t;\n',
      'named-assign.mjs':
        "import { left, right } from './named-assign.cts';\nconsole.log('named-assign', left, right(2));\n",
      // Its names through a CommonJS file that hands it on.
      'barrel.cjs': "module.exports = require('./barrel-of.ts');\n",
      'barrel-of.ts': "module.exports = require('./named.ts') as object;\n",
      'named.ts': 'exports.up = 1 as number;\nexports.down = 2 as number;\n',
      'barrel.mjs': "import { up, down } from './barrel.cjs';\nconsole.log('barrel', up, down);\n",
      // Resolving reads no types.
      'meta.mjs':
        "for (const id of ['./refused.ts', './m/cfg.ts', 'typed'])\n  console.log('meta', import.meta.resolve(id).split('/').pop());\n",
      'refused.ts': 'enum A { B }\n',
      'node_modules/typed/package.json': '{ "main": "index.ts" }',
      'node_modules/typed/index.ts': 'module.exports = 1 as number;\n',
      'tla.ts': 'export const t: number = await Promise.resolve(4);\n',
      'dyn.ts':
        "module.exports = (async (): Promise<unknown> => (await import('./cfg.ts')).flag)();\n",
      'm/package.json': '{ "type": "module" }',
      'm/main.ts':
        "import { flag } from './cfg.ts';\nconst n: number = 1;\nconsole.log('m', flag, n, typeof module);\n",
      'm/cfg.ts': 'export const flag: boolean = true;\n',
      'm/main.js': "import { flag } from './cfg.ts';\nconsole.log('mjs', flag);\n",
      'm/c.cts': "module.exports = 'cts in a module scope' as string;\n",
      'c/package.json': '{ "type": "commonjs" }',
      'c/esm.ts': 'export const no: number = 1;\n',
      'c/cjs.ts': 'exports.yes = 1 as number;\n',
      'line.ts':
        'type Pad = {\n  a: 1;\n};\n\nexports.where = function where(x: number): string {\n  const e: Error = new Error("w"); return String(e.stack).match(/line\\.ts:\\d+:\\d+/)![0];\n};\n',
    },
  },
  code: `
const show = (label, run) => {
  try { console.log(label, run()); } catch (e) { console.log(label, e.name, e.code, e.message.split('\\n')[0].replaceAll(__dirname, '<dir>')); }
};
const load = async (label, id) => {
  try { console.log(label, Object.keys(await import(id)).sort().join()); } catch (e) {
    console.log(label, e.name, e.code, e.message.split('\\n')[0].replaceAll(__dirname, '<dir>'));
  }
};
(async () => {
  show('req', () => require('./cfg.ts').flag);
  show('entry', () => Object.keys(require('./entry.ts')).length);
  show('plain', () => require('./plain.ts').n);
  show('cts', () => require('./a.cts').x);
  show('mts', () => require('./a.mts').m);
  show('bom', () => require('./bom.ts'));
  show('bang', () => require('./bang.ts'));
  show('decl', () => Object.keys(require('./decl.d.ts')).length);
  for (const id of ['./tla.ts', './c/esm.ts']) try { require(id); console.log('loaded', id); } catch { console.log('refused', id); }
  show('cjs in commonjs scope', () => require('./c/cjs.ts').yes);
  show('no extension', () => require('./cfg'));
  show('m', () => Object.keys(require('./m/main.ts')).length);
  show('m cts', () => require('./m/c.cts'));
  show('line', () => require('./line.ts').where(1));
  for (const id of ['./named.mjs', './c/esm.ts']) await import(id).then(() => console.log('loaded', id), () => console.log('refused', id));
  for (const id of ['./imp.mjs', './named-assign.mjs', './barrel.mjs', './barrel.cjs', './meta.mjs', './tla.ts', './m/main.js', './m/c.cts', './c/cjs.ts', './cfg', './decl.d.ts', './bom.ts', './bang.ts', './plain.ts']) await load(id, id);
  console.log('dyn', await require('./dyn.ts'));
  console.log(Object.keys(require.extensions).join(), process.features.typescript);
  console.log(JSON.stringify(Object.getOwnPropertyDescriptor(process.features, 'typescript'), (k, v) => typeof v === 'function' ? 'fn' : v));
})();
`,
};

export default c;
