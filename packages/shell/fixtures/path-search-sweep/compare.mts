/**
 * Two rifty answers to the sweep against the real tools': `node compare.mts <real dir> <base.json>
 * <pr.json> [--text]`. Per caller: rows where the base answers as the real tools, where the PR does,
 * where the base does and the PR not (exit 1 if any), where the PR mended, and the PR's other wrong
 * rows (quiet: exit 0 without stderr). An answer is its status and stdout; `--text` adds stderr
 * (at the terminal without bash's `bash: `, which a prompt's message lacks).
 * Families: `b39` — a first `pick` with its bit whose interpreter does not start; others are
 * declared gaps (`nox`: a file without its execute bit runs; `nest`: a script as interpreter;
 * `dir`: a directory as a second's interpreter; `loop`: a second linked to itself).
 */
import { readFileSync } from 'node:fs';

interface Answer {
  status?: number | null;
  stdout?: string;
  stderr?: string;
  error?: string;
  threw?: string;
}
type Answers = Record<string, Answer>;

const [dir, baseFile, prFile] = process.argv.slice(2);
if (!dir || !baseFile || !prFile)
  throw new Error('usage: compare.mts <real dir> <base> <pr> [--text]');
const text = process.argv.includes('--text');
const read = (file: string): Answers => JSON.parse(readFileSync(file, 'utf8'));
const real: Answers = Object.assign(
  {},
  ...['child', 'npm', 'hook'].map((p) => read(`${dir}/real-${p}.json`)),
);
const base = read(baseFile);
const pr = read(prFile);

const NEST = new Set(['abs script ok', 'chain ok', 'link to script', './ script ok']);
const NOT_STARTED = new Set([
  ...['bash CR', 'sh CR', 'abs absent', 'abs absent+arg', 'abs dir', 'abs no x', 'bare node'],
  ...[
    'bare script broken',
    './ absent',
    './ dir',
    './ no x',
    './ script broken',
    'abs script broken',
  ],
  ...['abs script CR', 'abs script no x', 'chain broken', 'dangling link'],
]);
function family(key: string): string {
  const [kind = '', mode, second = ''] = key.split('|');
  if (NEST.has(kind)) return 'nest';
  if (mode === 'no x' || second.endsWith('no x')) return 'nox';
  if (second === 'dir-interp') return 'dir';
  if (second === 'link to itself') return 'loop';
  return NOT_STARTED.has(kind) ? 'b39' : 'other';
}
const caller = (key: string) => {
  const [, , , who = '', line = ''] = key.split('|');
  return ['run', 'exec', 'pipe', 'set -e', 'status', 'subshell'].includes(line)
    ? who
    : `${who}: ${line}`;
};
const same = (key: string, a: Answer, b: Answer) => {
  const typed = key.split('|')[3]!.startsWith('terminal');
  const words = (r: Answer) =>
    typed ? r.stderr?.replace(/^bash: (line \d+: )?/gmu, '') : r.stderr;
  return (
    a.status === b.status &&
    a.stdout === b.stdout &&
    a.error === b.error &&
    'threw' in a === 'threw' in b &&
    (!text || words(a) === words(b))
  );
};
const quiet = (r: Answer) => r.status === 0 && !r.stderr && !r.error && !('threw' in r);

const rowsOf = new Map<string, Record<string, number>>();
const fell: string[] = [];
for (const key of Object.keys(real)) {
  const at = `${caller(key)} · ${family(key)}`;
  const counts = rowsOf.get(at) ?? {
    rows: 0,
    base: 0,
    pr: 0,
    fell: 0,
    mended: 0,
    wrong: 0,
    quiet: 0,
  };
  rowsOf.set(at, counts);
  const [r, b, p] = [real[key]!, base[key], pr[key]];
  if (!b || !p) throw new Error(`no answer: ${key}`);
  const baseRight = same(key, b, r);
  const prRight = same(key, p, r);
  counts.rows! += 1;
  if (baseRight) counts.base! += 1;
  if (prRight) counts.pr! += 1;
  if (baseRight && !prRight) {
    counts.fell! += 1;
    fell.push(key);
  }
  if (!baseRight && prRight) counts.mended! += 1;
  if (!prRight) {
    counts.wrong! += 1;
    if (quiet(p)) counts.quiet! += 1;
  }
}
console.log(
  '| caller · family | rows | base as real | PR as real | base as real, PR not | mended | PR wrong (quiet) |',
);
console.log('|---|---|---|---|---|---|---|');
const total = { rows: 0, base: 0, pr: 0, fell: 0, mended: 0, wrong: 0, quiet: 0 };
for (const [at, c] of [...rowsOf].sort(([a], [b]) => a.localeCompare(b))) {
  for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += c[k]!;
  if (c.fell || c.mended || process.argv.includes('--all'))
    console.log(
      `| ${at} | ${c.rows} | ${c.base} | ${c.pr} | ${c.fell} | ${c.mended} | ${c.wrong} (${c.quiet}) |`,
    );
}
const t = total;
console.log(
  `| all | ${t.rows} | ${t.base} | ${t.pr} | ${t.fell} | ${t.mended} | ${t.wrong} (${t.quiet}) |`,
);
for (const key of fell.slice(0, 20)) console.log(`fell: ${key} ${JSON.stringify(pr[key])}`);
process.exit(fell.length > 0 ? 1 : 0);
