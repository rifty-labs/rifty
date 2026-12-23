/** One part of the comparison (README): `run.ts <programs|test262|wrapped> <part> <parts>`, a JSON report. */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { build } from 'esbuild';
import { withoutInsertions } from '../../../packages/runtime-js/src/internal/async-context-text.ts';
import { rewriteScript } from '../../../packages/runtime-js/src/module-loader/script-rewrite.ts';
import { programs } from './programs.ts';

/**
 * Tell a getter (`Symbol.asyncIterator`, a thenable's `then`) read twice or early; the last is no
 * program, and V8 says so in other words.
 */
const KNOWN =
  /yield-star-a?sync-next\.js$|return-then-getter-ticks\.js$|await-using-invalid-for-in\.js$/;
const CRASHES = /for \(await using [^;]*;[^;]*;/;
const PROGRAMS = 3000;

interface Program {
  readonly name: string;
  readonly source: string;
  readonly harness: readonly string[];
  /** `$DONE` ends it. */
  readonly async: boolean;
}
interface RealmCell {
  readonly asyncContext: { c: object | null; e: unknown };
  activateAsyncContext(): void;
  runInFrame(frame: object, fn: () => unknown, self: unknown, args: unknown[]): unknown;
}
type Mode = 'source' | 'rewritten' | 'rewritten, with a store';

const [kind = 'programs', part = '0', parts = '1'] = process.argv.slice(2);
const corpus = process.env.RIFTY_TEST262 ?? '';
const bundle = await build({
  entryPoints: [join(import.meta.dirname, 'realm-cell.ts')],
  bundle: true,
  format: 'iife',
  write: false,
});
const cellScript = new vm.Script(bundle.outputFiles[0]?.text ?? '');
const harness = new Map<string, vm.Script>();
function harnessFile(name: string): vm.Script {
  const known = harness.get(name);
  if (known) return known;
  const script = new vm.Script(readFileSync(join(corpus, 'harness', name), 'utf8'));
  harness.set(name, script);
  return script;
}
const turn = () => new Promise((resolve) => setImmediate(resolve));
// Programs reject and throw late; what they print tells.
process.on('unhandledRejection', () => {});
process.on('uncaughtException', () => {});

const SETUP = `(rewrite, strip) => {
  const { toString } = Function.prototype, { apply } = Reflect;
  Function.prototype.toString = { toString() { return strip(apply(toString, this, [])); } }.toString;
  for (const mark of ['ªª', 'ªªª', 'ªªªª']) Object.defineProperty(globalThis, mark, { value: ª });
  ª.e = class { constructor(text) { this.ª = typeof text === 'string' ? rewrite(text) : text; } };
}`;

async function printed(program: Program, source: string, mode: Mode): Promise<string> {
  const lines: string[] = [];
  let over = false;
  const print = (line: unknown): void => {
    lines.push(String(line));
    over ||= !program.async || /^Test262:Async/.test(String(line));
  };
  const context = vm.createContext({ print, console: { log: print } }) as Record<string, unknown>;
  const run = (text: string): unknown => vm.runInContext(text, context);
  const rewrite = (text: string): string => (mode === 'source' ? text : rewriteScript(text).source);
  const evalScript = (text: string): unknown => run(rewrite(text));
  context.$262 = { evalScript, global: run('globalThis'), gc() {}, agent: {} };
  let cell: RealmCell | undefined;
  if (mode !== 'source') {
    run('var queueMicrotask = ((P) => (f) => { P.resolve().then(f); })(Promise);');
    cellScript.runInContext(context);
    cell = context.realmCell as RealmCell;
    run('delete globalThis.realmCell');
    (run(SETUP) as (...given: unknown[]) => void)(rewrite, withoutInsertions);
    if (mode === 'rewritten, with a store') cell.activateAsyncContext();
  }
  const start = (): unknown => {
    for (const name of program.harness) harnessFile(name).runInContext(context);
    return new vm.Script(source, { filename: 'program.js' }).runInContext(context, {
      timeout: 5000,
    });
  };
  try {
    if (mode === 'rewritten, with a store') cell?.runInFrame({}, start, undefined, []);
    else start();
  } catch (error) {
    const { name, message } = (error ?? {}) as { name?: unknown; message?: unknown };
    lines.push(`threw ${String(name)}: ${String(message ?? error)}`);
    over = true;
  }
  for (let i = 0; i < 60 && !over; i++) await turn();
  for (let i = 0; i < 3; i++) await turn();
  if (cell && cell.asyncContext.c !== null) lines.push('a frame left between jobs');
  return lines.join('\n');
}

function* corpusPrograms(): Generator<Program> {
  const files = ['test/language', 'test/annexB/language'].flatMap((root) =>
    readdirSync(join(corpus, root), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.js') && !file.includes('_FIXTURE'))
      .map((file) => join(root, file)),
  );
  for (const name of files.sort().filter((_, i) => i % Number(parts) === Number(part))) {
    const text = readFileSync(join(corpus, name), 'utf8');
    const meta = /\/\*---([\s\S]*?)---\*\//.exec(text)?.[1] ?? '';
    const flags = /^flags:\s*\[(.*?)\]/m.exec(meta)?.[1] ?? '';
    const given = /^includes:\s*\[([\s\S]*?)\]/m.exec(meta)?.[1]?.split(',') ?? [];
    const listed = /^includes:\s*\n((?:\s+-.*\n?)+)/m.exec(meta)?.[1]?.split('\n') ?? [];
    const includes = [...given, ...listed].map((n) => n.replace(/^\s*-?\s*/, '').trim());
    const async = /\basync\b/.test(flags);
    if (/\bmodule\b|\braw\b/.test(flags) || CRASHES.test(text)) continue;
    if (kind === 'wrapped' && (async || /^negative:/m.test(meta))) continue;
    for (const strict of [false, true]) {
      if (strict ? /\bnoStrict\b/.test(flags) : /\bonlyStrict\b/.test(flags)) continue;
      const directive = strict ? '"use strict";' : '';
      const wrapped = `${directive}(async function () { await 0;\n${text}\n}).call(this).then(() => print('end'), (e) => print('rejected ' + (e && e.name) + ' ' + (e && e.message)));`;
      yield {
        name: strict ? `strict ${name}` : name,
        source: kind === 'wrapped' ? wrapped : `${directive}\n${text}`,
        harness: ['assert.js', 'sta.js', 'doneprintHandle.js', ...includes.filter(Boolean)],
        async,
      };
    }
  }
}
function* randomPrograms(): Generator<Program> {
  let i = 0;
  for (const source of programs(1 + Number(part), PROGRAMS))
    yield { name: `seed ${1 + Number(part)}, program ${i++}`, source, harness: [], async: false };
}

const report = { rewritten: 0, known: 0, differ: [] as string[] };
for (const program of kind === 'programs' ? randomPrograms() : corpusPrograms()) {
  const rewritten = rewriteScript(program.source).source;
  if (rewritten === program.source) continue;
  report.rewritten++;
  const expected = await printed(program, program.source, 'source');
  for (const mode of ['rewritten', 'rewritten, with a store'] as const) {
    const actual = await printed(program, rewritten, mode);
    if (actual === expected) continue;
    if (KNOWN.test(program.name)) report.known++;
    else {
      const shown = kind === 'programs' ? `\n${program.source.split('\nover(')[1]}` : '';
      report.differ.push(`${program.name}, ${mode}${shown}\n  - ${expected}\n  + ${actual}`);
    }
    break;
  }
}
process.stdout.write(JSON.stringify(report), () => process.exit(0));
