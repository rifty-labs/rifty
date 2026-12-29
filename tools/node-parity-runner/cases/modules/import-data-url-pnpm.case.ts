import type { ParityCase } from '../../src/types.ts';

/**
 * What pnpm 12.30.1 gives every `run`, `exec` and install script with a shared store: `NODE_OPTIONS` with
 * `--import` of a `data:` module that puts `NODE_PATH` behind `import`, and `NODE_PATH` for `require`.
 * The module is pnpm's (MIT), without its branch for a Node that has no `registerHooks`.
 */
const PNPM = String.raw`const { register, registerHooks } = await import('node:module')
if (registerHooks) {
  const { readFileSync } = await import('node:fs')
  const { basename, delimiter, dirname, extname, join } = await import('node:path')
  const { fileURLToPath, pathToFileURL } = await import('node:url')
  const nodePaths = (process.env.NODE_PATH ?? '').split(delimiter).filter(Boolean)
  const isBareSpecifier = (specifier) => !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('#') && !specifier.includes(':')
  const isEntryPointUnknownToEsm = (resolved, context) => context.parentURL === undefined && [...(context.conditions ?? ['import'])].includes('import') && resolved.format == null && resolved.url.startsWith('file:') && !['', '.js'].includes(extname(new URL(resolved.url).pathname)) && !isInModulePackage(fileURLToPath(resolved.url))
  const isInModulePackage = (path) => {
    for (let dir = dirname(path); basename(dir) !== 'node_modules'; dir = dirname(dir)) {
      try {
        return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, '')).type === 'module'
      } catch (error) {
        if (error?.code !== 'ENOENT' || dirname(dir) === dir) return false
      }
    }
    return false
  }
  const markUnknownEntryPointAsCommonJs = (resolved, context) => isEntryPointUnknownToEsm(resolved, context) ? { ...resolved, format: 'commonjs' } : resolved
  registerHooks({
    resolve (specifier, context, nextResolve) {
      try {
        return markUnknownEntryPointAsCommonJs(nextResolve(specifier, context), context)
      } catch (originalError) {
        if (originalError?.code !== 'ERR_MODULE_NOT_FOUND' || !isBareSpecifier(specifier)) throw originalError
        const { parentURL } = context
        try {
          for (const nodePath of nodePaths) {
            try {
              return nextResolve(specifier, { ...context, parentURL: pathToFileURL(nodePath + '/x').href })
            } catch (fallbackError) {
              if (fallbackError?.code !== 'ERR_MODULE_NOT_FOUND') throw fallbackError
            }
          }
        } finally {
          context.parentURL = parentURL
        }
        throw originalError
      }
    },
  })
}
`;
const IMPORT = `--import=data:text/javascript,${encodeURIComponent(PNPM)}`;
const LOG = `--import=data:text/javascript,${encodeURIComponent("console.log('first', import.meta.url.slice(0, 21), process.argv.length)")}`;

const RUNS: readonly (readonly [args: readonly string[], options?: string])[] = [
  [['main.cjs']],
  [['main.mjs']],
  [['bin/cli']],
  [['bin/cli.foo']],
  [['module/cli.foo']],
  [['-e', "console.log(require('hidden'))"]],
  [['--input-type=module', '-e', "import hidden from 'hidden'; console.log(hidden)"]],
  [['missing.mjs']],
  [['parent.cjs']],
  [[LOG, 'main.mjs']],
  [[LOG, 'main.cjs'], ''],
  [['--import', 'data:text/javascript,throw new RangeError("of the preload")', 'main.cjs'], ''],
  [['--import=data:text/plain,1', 'main.cjs'], ''],
  [
    [
      '--experimental-import-meta-resolve',
      '--input-type=module',
      '-e',
      "for (const url of ['https://a.invalid/x', 'xyz:x']) try { console.log(import.meta.resolve(url), import.meta.resolve(url, 5)); } catch (error) { console.log(error.code); }",
    ],
    '',
  ],
];

export default {
  kind: 'child-worker',
  cwd: '/project',
  expectedPhysicalWorkers: RUNS.length + 1,
  drainCapMs: 60_000,
  setup: {
    files: {
      'project/node_modules/.pnpm/node_modules/hidden/index.js': "module.exports = 'hidden';",
      'project/node_modules/.pnpm/node_modules/hidden/package.json':
        '{"name":"hidden","main":"index.js"}',
      'project/node_modules/shown/index.js': "module.exports = 'shown';",
      'project/main.cjs':
        "console.log(require('hidden'), require('shown')); import('hidden').then((m) => console.log(m.default));",
      'project/main.mjs':
        "import hidden from 'hidden'; import shown from 'shown'; import { createRequire } from 'node:module'; console.log(hidden, shown, createRequire(import.meta.url)('hidden'), (await import('hidden')).default);",
      'project/missing.mjs':
        "try { await import('nowhere'); } catch (error) { console.log(error.code, error.message.replace(/from .*project/, 'from <project>')); } try { await import('./nowhere.mjs'); } catch (error) { console.log(error.code); }",
      'project/bin/cli':
        "#!/usr/bin/env node\nconsole.log('cli', typeof require, require('hidden'));",
      'project/bin/cli.foo': "console.log('foo', typeof require, require('hidden'));",
      'project/module/package.json': '{"type":"module"}',
      'project/module/cli.foo': 'console.log(1);',
      'project/parent.cjs':
        "const { stdout, stderr, status } = require('node:child_process').spawnSync(process.execPath, ['main.mjs'], { encoding: 'utf8' }); console.log(status, stdout, stderr.split('\\n')[0]);",
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const path = require('node:path');
    (async () => {
      for (const [args, NODE_OPTIONS = ${JSON.stringify(IMPORT)}] of ${JSON.stringify(RUNS)}) {
        const NODE_PATH = ['node_modules/.pnpm/node_modules', 'node_modules'].map((dir) => path.resolve(dir)).join(':');
        const child = spawn('node', args, { env: { ...process.env, NODE_OPTIONS, NODE_PATH } });
        const text = { stdout: '', stderr: '' };
        for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (part) => { text[name] += part; });
        const status = await new Promise((resolve) => child.on('close', resolve));
        console.log('$', args.map((arg) => arg.slice(0, 40)).join(' '), status);
        console.log(text.stdout);
        console.log(text.stderr.split('\\n').filter((line) => /^\\w*Error/.test(line)).join('\\n').replaceAll(process.cwd(), '<project>').replace(/ \\[ERR_\\w+\\]| \\{$/gm, ''));
      }
    })();
  `,
} satisfies ParityCase;
