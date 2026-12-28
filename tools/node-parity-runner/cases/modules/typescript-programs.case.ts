import type { ParityCase } from '../../src/types.ts';

/** `node file.ts`: programs, workers and forks written in TypeScript, and what a refused one prints. */
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 27,
  cwd: '/project',
  setup: {
    files: {
      'project/cfg.ts': 'export const flag: boolean = true;\n',
      'project/plain.ts': "const n: number = 1;\nconsole.log('plain', n);\n",
      'project/entry.ts':
        "import { flag } from './cfg.ts';\nconst n: number = 1;\nconsole.log('entry', flag, n);\n",
      'project/req.cjs': "console.log('req', require('./cfg.ts').flag);\n",
      'project/imp.mjs': "import { flag } from './cfg.ts';\nconsole.log('imp', flag);\n",
      'project/m/package.json': '{ "type": "module" }',
      'project/m/cfg.ts': 'export const flag: boolean = true;\n',
      'project/m/main.ts':
        "import { flag } from './cfg.ts';\nconst n: number = 1;\nconsole.log('m', flag, n);\n",
      'project/m/main.js': "import { flag } from './cfg.ts';\nconsole.log('mjs', flag);\n",
      'project/a.mts': "const n: number = 2;\nconsole.log('mts', n, import.meta.main);\n",
      'project/a.cts': "const n: number = 2;\nconsole.log('cts', n, require.main === module);\n",
      'project/args.ts': 'console.log(process.argv.slice(2) as string[]);\n',
      'project/api.ts':
        "const { stripTypeScriptTypes: strip } = require('node:module') as any;\nconsole.log(strip('let a: 1'), strip('let b: 1'));\n",
      'project/enum.ts': 'const n: number = 1;\nenum Color { Red }\nconsole.log(Color.Red, n);\n',
      'project/m/enum.ts': 'enum Color { Red }\nconsole.log(Color.Red);\n',
      'project/bad.ts': 'const a: = 1;\n',
      'project/noext.mts': "import './cfg';\n",
      'project/throws.ts':
        "interface A {\n  b: number;\n}\nfunction fail(a: A): never {\n  throw new Error('x' + a.b);\n}\nfail({ b: 1 });\n",
      'project/m/view.tsx': 'export const v: number = 1;\n',
      'project/node_modules/p/index.ts': 'console.log(1 as number);\n',
      'project/worker.ts':
        "import { Worker, isMainThread, parentPort } from 'node:worker_threads';\nif (isMainThread) {\n  const w: Worker = new Worker(new URL('./thread.ts', import.meta.url));\n  w.on('message', (m: unknown) => console.log('from worker', m));\n}\n",
      'project/thread.ts':
        "import { parentPort } from 'node:worker_threads';\nconst n: number = 5;\nparentPort!.postMessage(n);\n",
      'project/worker.cts':
        "const { Worker } = require('node:worker_threads') as any;\nnew Worker(__dirname + '/thread.ts').on('message', (m: number) => console.log('from cts worker', m));\n",
      'project/hook.cjs':
        "require.extensions['.ts'] = (m, f) => m._compile(require('node:fs').readFileSync(f, 'utf8').replace(/enum Color .*/, 'const Color = { Red: 7 };').replace(/: \\w+ =/g, ' ='), f);\n",
      'project/m/cli.ts':
        "#!/usr/bin/env node\nconst n: number = 3;\nexport {};\nconsole.log('cli', n);\n",
      // `Module.runMain` of the ES module the file is already, running or done.
      'project/again.ts':
        "import './run-again.cjs';\nexport const x: number = 1;\nconsole.log('again', x);\n",
      'project/run-again.cjs': "require('node:module').runMain(require.resolve('./again.ts'));\n",
      'project/required.ts': "export const x: number = 1;\nconsole.log('required', x);\n",
      'project/run-required.cjs':
        "const file = require.resolve('./required.ts');\nrequire(file);\nrequire('node:module').runMain(file);\n",
      'project/linked.cts': 'exports.n = 1 as number;\n',
      'project/leaf.js': 'exports.before = 1;\n',
      'project/leaf.cts': 'exports.before = 1 as number;\n',
      'project/of-leaf-js.cjs': "module.exports = require('./leaf.js');\n",
      'project/of-leaf-cts.cjs': "module.exports = require('./leaf.cts');\n",
      // The names of a CommonJS file go with its `require.cache` entry and its text.
      'project/evict.cjs': `(async () => {
  for (const [leaf, of] of [['./leaf.js', './of-leaf-js.cjs'], ['./leaf.cts', './of-leaf-cts.cjs']]) {
    await import(of);
    delete require.cache[require.resolve(leaf)];
    require('node:fs').writeFileSync(require.resolve(leaf), 'exports.after = 2;');
    const m = await import(leaf);
    console.log('evicted', leaf, m.after, m.default.after);
  }
})();
`,
      'project/rewrite.cjs':
        "require('node:fs').writeFileSync(__dirname + '/linked.cts', 'exports.n = 2 as number;');\n",
      'project/linked.mjs':
        "import './rewrite.cjs';\nimport { n } from './linked.cts';\nconsole.log('linked', n);\n",
      'project/fork.cts':
        "const { fork } = require('node:child_process');\nif (process.send) process.send(7 as number);\nelse fork(__filename).on('message', (m: number) => console.log('from fork', m));\n",
    },
  },
  code: `
const { spawn } = require('node:child_process');
const run = (args) => new Promise((resolve) => {
  const child = spawn(process.execPath, args);
  const out = ['', ''];
  child.stdout.on('data', (d) => { out[0] += d; });
  child.stderr.on('data', (d) => { out[1] += d; });
  child.on('close', (code) => resolve([code, ...out]));
});
(async () => {
  const programs = [['plain.ts'], ['entry.ts'], ['req.cjs'], ['imp.mjs'], ['m/main.ts'], ['m/main.js'], ['a.mts'], ['a.cts'],
    ['args.ts', 'x', '--y'], ['api.ts'], ['enum.ts'], ['m/enum.ts'], ['bad.ts'], ['noext.mts'], ['throws.ts'], ['m/view.tsx'],
    ['node_modules/p/index.ts'], ['worker.ts'], ['worker.cts'], ['fork.cts'],
    ['-r', './hook.cjs', 'enum.ts'], ['-r', './hook.cjs', 'entry.ts'], ['m/cli.ts'], ['linked.mjs'],
    ['evict.cjs'], ['again.ts'], ['run-required.cjs']];
  for (const args of programs) {
    const [code, out, err] = await run(args);
    console.log(args.join(' '), code);
    process.stdout.write(out);
    // This realm prints no \` [CODE]\`; a brace behind the message is Node's behind its last frame. The
    // browser rows compare the whole report.
    const lines = err.replaceAll(process.cwd(), '<cwd>').split('\\n').map((l) => l.replace(/ \\[ERR_\\w+\\]:/, ':').replace(/ \\{$/, ''));
    const at = lines.findIndex((l) => /^\\w*Error: /.test(l));
    if (at !== -1) console.log((/TYPESCRIPT_SYNTAX/.test(err) || / not supported| token/.test(lines[at]) ? lines.slice(Math.max(0, lines.findIndex((l) => /ts:\\d+$/.test(l))), at + 1).filter(Boolean) : [lines[at]]).join('\\n'));
  }
})();
`,
};

export default c;
