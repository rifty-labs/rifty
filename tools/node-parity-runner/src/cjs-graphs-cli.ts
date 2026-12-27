/**
 * `pnpm -s test:cjs-graphs [--seed <n>] [--count <n>] [--hooks] [--show <n>]`: random graphs of
 * CommonJS files that ES modules import by name, run on Node and on rifty's loader. For whoever
 * touches how the loader finds, keeps or drops the names of a CommonJS file.
 *
 * A graph re-exports in cycles, by stars, under a condition, through a `require.extensions` handler;
 * its program imports and requires by plain and `?query` URLs, edits files, deletes `require.cache`
 * entries; with `--hooks` it registers `load` and `resolve` hooks and takes them off on the way.
 *
 * Rifty is not Node on all of them (`docs/backlog/runtime-js/esm-loader-node-divergences.md`), so the
 * question is what a change loses: `RIFTY_LOADER` = path of another tree's `module-loader/loader.ts`
 * (main's), and the exit code is 1 when that one answers a graph as Node and this one does not.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { MemoryFsSync } from '@riftydev/vfs/internal';

type Files = Record<string, string>;
type CreateModuleLoader = typeof import('@riftydev/runtime-js/loader').createModuleLoader;
interface Graph {
  out(line: string): void;
  write(file: string, text: string): void;
  hooks: { deregister(): void }[];
}

const { values } = parseArgs({
  options: {
    seed: { type: 'string', default: '1' },
    count: { type: 'string', default: '1000' },
    show: { type: 'string', default: '5' },
    hooks: { type: 'boolean', default: false },
  },
});

let state = Number(values.seed);
const random = (n: number): number => {
  state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
  return (state >>> 8) % n;
};
const pick = <T>(from: readonly T[]): T => from[random(from.length)] as T;
const times = (n: number, make: (i: number) => string): string[] =>
  Array.from({ length: n }, (_, i) => make(i));

const REPORT = `const report = (ns) => out(Object.keys(ns ?? {}).sort().map((k) => k + ':' + typeof ns[k]).join());
const failed = (error) => out(error.name + ' ' + (error.code ?? '') + (error.message === 'denied' ? '!' : ''));`;

function commonJs(i: number, files: readonly string[]): string {
  let text = `function __exportStar(m, e) { for (const k in m) if (!(k in e)) e[k] = m[k]; }\nexports.n${i} = ${i};`;
  if (!random(6)) text += ' exports.toString = 1;';
  for (let left = random(3); left > 0; left--) {
    const to = `require("${random(9) ? `./${pick(files)}` : pick(['./missing.cjs', 'node:path', './data.json', './real.mjs'])}")`;
    if (!random(4)) text += ' if (globalThis.__never)';
    text += pick([
      ` module.exports = { ...${to} };`,
      ` try { module.exports = ${to}; } catch {}`,
      ` __exportStar(${to}, exports);`,
      ` module.exports = { k: ${to}, z: 1 };`,
    ]);
  }
  if (!random(8))
    text +=
      ' require.extensions[".x"] = require.extensions[".js"]; module.exports = require("./handled.x");';
  if (!random(15)) text += ' module.exports = null;';
  if (!random(20)) text += ' throw new Error("ran");';
  return text;
}

function esModule(i: number, count: number, files: readonly string[]): string {
  const bound: string[] = [];
  const body = times(1 + random(4), (k) => {
    const from = i + 1 < count && !random(4) ? `./e${i + 1}.mjs` : url(pick(files));
    const kind = random(5);
    if (kind === 0) return `import "${from}";`;
    if (kind === 1 && !from.includes('.mjs')) return `import v${k} from "${from}";`;
    if (kind === 2) return `export * from "${from}";`;
    if (kind === 3) return `import * as v${k} from "${from}"; report(v${k});`;
    bound.push(`typeof v${k}`);
    return `import { ${pick([...files.map((_, n) => `n${n}`), 'toString', 'default'])} as v${k} } from "${from}";`;
  });
  return `const { out } = globalThis.__graph;\n${REPORT}\n${body.join('\n')}\nout([${bound}].join());`;
}

const url = (file: string): string => `./${file}${random(3) ? '' : `?${1 + random(2)}`}`;

/** Text that differs by route and by turn, as a transform's; a refusal; a pass; one that takes hooks off; `resolve` alone. */
const hook = (files: readonly string[]): string =>
  pick([
    `{ load(url, context, next) { const got = next(url, context); if (!/\\/f[02]\\./.test(url)) return got;
      out('load ' + url.split('/').pop());
      return { ...got, source: got.source + ' exports.' + (context.conditions.includes('import') ? 'viaImport' : 'viaRequire') + ' = 1; exports.turn' + turn + ' = 1;' }; } }`,
    `{ load(url, context, next) { if (url.includes('/${pick(files)}') && turn === ${random(3)}) throw new Error('denied'); return next(url, context); } }`,
    '{ load: (url, context, next) => next(url, context) }',
    `{ load(url, context, next) { if (/\\/f1\\./.test(url)) hooks.pop()?.deregister(); const got = next(url, context);
      return /\\/f\\d\\./.test(url) ? { ...got, source: got.source + ' exports.given' + turn + ' = 1;' } : got; } }`,
    '{ resolve: (specifier, context, next) => next(specifier, context) }',
  ]);

function graph(): Files {
  const names = times(2 + random(4), (i) => `f${i}.${pick(['cjs', 'cjs', 'js'])}`);
  const files: Files = {
    'data.json': '{"j":1}',
    'real.mjs': 'export const r = 1;',
    'handled.x': 'exports.hx = 1;',
  };
  names.forEach((name, i) => {
    files[name] = commonJs(i, names);
  });
  const modules = 1 + random(3);
  for (let i = 0; i < modules; i++) files[`e${i}.mjs`] = esModule(i, modules, names);

  const evict = (list: readonly string[]): string =>
    `for (const file of ${JSON.stringify(list)}) delete require.cache[require.resolve('./' + file)];`;
  const steps = times(3 + random(6), (i) => {
    const file = pick(names);
    const kind = random(values.hooks ? 10 : 8);
    if (kind < 3)
      return `await import("${random(2) ? url(file) : url(`e${random(modules)}.mjs`)}").then(report, failed);`;
    if (kind === 3) return `try { report(require("./${file}")); } catch (error) { failed(error); }`;
    if (kind === 4) return evict([file]);
    if (kind === 5) return evict(names);
    if (kind < 8)
      return `turn += 1; write("${file}", "exports.edit${i} = 1; " + ${JSON.stringify(files[file])});`;
    if (kind === 8) return `hooks.push(registerHooks(${hook(names)}));`;
    return 'hooks.pop()?.deregister();';
  });
  files['main.mjs'] = [
    "import { createRequire, registerHooks } from 'node:module';",
    'const require = createRequire(import.meta.url); const { out, write, hooks } = globalThis.__graph; let turn = 0;',
    REPORT,
    ...(values.hooks && random(3) ? [`hooks.push(registerHooks(${hook(names)}));`] : []),
    ...steps,
    `await import("${url(pick(names))}").then(report, failed);`,
  ].join('\n');
  return files;
}

function onNode(graphs: readonly Files[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'cjs-graphs-'));
  try {
    graphs.forEach((files, i) => {
      mkdirSync(join(dir, `${i}`));
      for (const [name, text] of Object.entries(files))
        writeFileSync(join(dir, `${i}`, name), text);
    });
    // A failed link can also reject past its `import()` (`ERR_INTERNAL_ASSERTION`).
    writeFileSync(
      join(dir, 'run.mjs'),
      `import fs from 'node:fs'; import { createRequire } from 'node:module';
process.on('uncaughtException', () => {});
const all = [];
for (let i = 0; i < ${graphs.length}; i++) {
  delete createRequire(import.meta.url).extensions['.x'];
  const lines = [], hooks = [];
  globalThis.__graph = { out: (line) => lines.push(line), hooks, write: (f, text) => fs.writeFileSync(new URL('./' + i + '/' + f, import.meta.url), text) };
  try { await import('./' + i + '/main.mjs'); } catch (error) { lines.push('main ' + error.name); }
  for (const hook of hooks) hook.deregister();
  all.push(lines.join(' | '));
}
fs.writeFileSync(new URL('./out.json', import.meta.url), JSON.stringify(all));
process.exit(0);`,
    );
    const run = spawnSync(process.execPath, ['--no-warnings', join(dir, 'run.mjs')], {
      encoding: 'utf8',
    });
    if (run.status !== 0) throw new Error(`Node: ${run.signal ?? run.status}\n${run.stderr}`);
    return JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8')) as string[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function onRifty(graphs: readonly Files[], from: string): Promise<string[]> {
  const { createModuleLoader } = (await import(from)) as { createModuleLoader: CreateModuleLoader };
  const all: string[] = [];
  for (const files of graphs) {
    const lines: string[] = [];
    const vfs = new MemoryFsSync();
    const load = (given: Files) =>
      vfs.loadFixture(
        Object.fromEntries(Object.entries(given).map(([name, text]) => [`/work/${name}`, text])),
      );
    load(files);
    const given: Graph = {
      out: (line) => lines.push(line),
      hooks: [],
      write: (name, text) => load({ [name]: text }),
    };
    (globalThis as { __graph?: Graph }).__graph = given;
    try {
      await createModuleLoader(vfs, { cwd: '/work' }).import('./main.mjs', '/work/x.mjs');
    } catch (error) {
      lines.push(`main ${(error as Error).name}`);
    }
    all.push(lines.join(' | '));
  }
  return all;
}

const graphs = Array.from({ length: Number(values.count) }, graph);
const node = onNode(graphs);
const mine = await onRifty(graphs, '@riftydev/runtime-js/loader');
const other = process.env.RIFTY_LOADER
  ? await onRifty(graphs, pathToFileURL(process.env.RIFTY_LOADER).href)
  : undefined;
const asNode = (answers: readonly string[]) =>
  answers.filter((answer, i) => answer === node[i]).length;
console.log(`${graphs.length} graphs, seed ${values.seed}: as Node ${asNode(mine)}`);
const differs = graphs.map((_, i) => i).filter((i) => mine[i] !== node[i]);
const lost = other && differs.filter((i) => other[i] === node[i]);
if (other && lost) {
  const gained = mine.filter((answer, i) => answer === node[i] && other[i] !== node[i]).length;
  console.log(`RIFTY_LOADER: as Node ${asNode(other)}; lost ${lost.length}, gained ${gained}`);
}
for (const i of (lost ?? differs).slice(0, Number(values.show))) {
  console.log(`\n#${i}\n  node  ${node[i]}\n  rifty ${mine[i]}`);
  for (const [name, text] of Object.entries(graphs[i] as Files))
    console.log(`--- ${name}\n${text}`);
}
process.exit(lost?.length ? 1 : 0);
