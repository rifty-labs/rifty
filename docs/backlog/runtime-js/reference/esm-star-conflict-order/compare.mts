/**
 * From the root: `node_modules/.bin/tsx <this> [<seed>…] [--count 300] [--deep] [--at-once] [--main <tree>]`.
 * Runs `graphs.mjs` of each seed, or without one `programs.mjs`, on Node and on this tree; with `--main`
 * also on that installed tree, and lists what it answers as Node and this tree does not (then exits 1).
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { graphs } from './graphs.mjs';
import fixed from './programs.mjs';

interface Program {
  readonly name: string;
  readonly dir: string;
  readonly steps: readonly string[];
}
interface Batch {
  readonly files: Record<string, string>;
  readonly programs: readonly Program[];
}

const self = fileURLToPath(import.meta.url);
const root = resolve(self, '../../../../../..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    count: { type: 'string', default: '300' },
    deep: { type: 'boolean', default: false },
    'at-once': { type: 'boolean', default: false },
    main: { type: 'string' },
    // One side of one batch, in a process of its own: `node`, or a tree.
    side: { type: 'string' },
  },
});

const batchOf = (seed: string | undefined): Batch =>
  seed === undefined
    ? fixed
    : graphs({
        seed: Number(seed),
        count: Number(values.count),
        deep: values.deep,
        atOnce: values['at-once'],
      });

const programText = (programs: readonly Program[]) => `
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const value = (v) => typeof v === 'object' ? 'ns{' + Object.keys(v) + '}' : v;
const show = (ns) => Object.keys(ns).filter((k) => k !== '__esModule').sort()
  .map((k) => { try { return k + '=' + value(ns[k]); } catch (e) { return k + '!' + e.name; } }).join(',') || 'empty';
const fail = (e) => e.code ?? e.name;
const load = (dir, name) => {
  const path = './' + dir + '/' + name.replace('!', '') + '.mjs';
  if (name[0] !== '!') return import(path).then(show, fail);
  try { return show(require(path)); } catch (e) { return fail(e); }
};
for (const { dir, steps } of ${JSON.stringify(programs)}) {
  const got = [];
  for (const step of steps) got.push(...await Promise.all(step.split('+').map((name) => load(dir, name))));
  console.log(JSON.stringify(got));
}
`;

async function runSide(side: string): Promise<void> {
  const { files, programs } = batchOf(positionals[0]);
  const node = side === 'node';
  const runner = `tools/node-parity-runner/src/run-in-${node ? 'node' : 'rifty'}.ts`;
  const loaded = await import(pathToFileURL(resolve(node ? root : side, runner)).href);
  const run = node ? loaded.runInNode : loaded.runInRifty;
  process.stdout.write(
    await run({ kind: 'esm', setup: { files }, code: programText(programs) }),
    () => process.exit(0),
  );
}

function answers(side: string, seed: string | undefined): string[][] {
  const flags = ['--side', side, '--count', values.count];
  if (values.deep) flags.push('--deep');
  if (values['at-once']) flags.push('--at-once');
  const out = execFileSync(
    process.execPath,
    [...process.execArgv, self, ...(seed ? [seed] : []), ...flags],
    { encoding: 'utf8', cwd: root, maxBuffer: 1 << 28 },
  );
  return out
    .split('\n')
    .filter((line) => line.startsWith('['))
    .map((line) => JSON.parse(line));
}

if (values.side) await runSide(values.side);
else {
  let broken = 0;
  for (const seed of positionals.length ? positionals : [undefined]) {
    const { programs } = batchOf(seed);
    const [node, again] = [answers('node', seed), answers('node', seed)];
    const here = answers(root, seed);
    const main = values.main ? answers(resolve(values.main), seed) : undefined;
    for (const side of [node, again, here, ...(main ? [main] : [])])
      if (side.length !== programs.length)
        throw new Error(`${side.length} of ${programs.length} programs answered`);
    const counts = { loads: 0, unsteady: 0, asNode: 0, mainAsNode: 0, repeated: 0, broken: 0 };
    programs.forEach(({ name, steps }, at) => {
      const told = node[at] as string[];
      const loads = steps.join('+').split('+');
      let from = 0;
      const stepStart = steps.flatMap((step) => {
        const start = from;
        const width = step.split('+').length;
        from += width;
        return Array<number>(width).fill(start);
      });
      if (seed === undefined) {
        const row = [name, steps.join(' '), told, ...(main ? [main[at]] : []), here[at]];
        console.log(
          `| ${row.map((cell) => (Array.isArray(cell) ? cell.join(' ; ') : cell)).join(' | ')} |`,
        );
      }
      loads.forEach((load, i) => {
        counts.loads++;
        if (told[i] !== again[at]?.[i]) return counts.unsteady++;
        if (told[i] === here[at]?.[i]) counts.asNode++;
        if (told[i] !== main?.[at]?.[i]) return;
        counts.mainAsNode++;
        if (told[i] === here[at]?.[i]) return;
        // Node answers with the link error it kept, rifty links the module again (residual 4).
        const file = load.replace('!', '');
        const refused = (each: string, j: number) =>
          each.replace('!', '') === file && told[j] === 'SyntaxError';
        // Of an earlier step: together with it, the module may not have failed yet.
        if (refused(load, i) && loads.slice(0, stepStart[i]).some(refused))
          return counts.repeated++;
        counts.broken++;
        console.log(
          `${name} [${steps.join(' ')}] load ${i + 1}, ${load}: Node and main ${told[i]}, here ${here[at]?.[i]}`,
        );
      });
    });
    broken += counts.broken;
    console.log(seed ?? 'programs', JSON.stringify(counts));
  }
  if (broken) process.exitCode = 1;
}
