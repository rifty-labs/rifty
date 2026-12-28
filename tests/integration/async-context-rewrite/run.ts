/** One part of the comparison (README): `run.ts <programs|test262|wrapped|trees> <part> <parts>`, a JSON report. */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { build } from 'esbuild';
import { sourceColumn } from '../../../packages/runtime-js/src/builtins/vm/callsite-projection.ts';
import { withoutInsertions } from '../../../packages/runtime-js/src/internal/async-context-text.ts';
import {
  asyncToken,
  collectAsyncContextWraps,
  parseNotingAsync,
} from '../../../packages/runtime-js/src/module-loader/async-context-rewrite.ts';
import { applyEdits } from '../../../packages/runtime-js/src/module-loader/esm-edits.ts';
import { rewriteScript } from '../../../packages/runtime-js/src/module-loader/script-rewrite.ts';
import type { Options } from './acorn.ts';
import { programs } from './programs.ts';
import { placesDifference, treeDifference } from './tree.ts';

/**
 * Tell a getter (`Symbol.asyncIterator`, a thenable's `then`) read twice or early; the last is no
 * program, and V8 says so in other words.
 */
const KNOWN =
  /yield-star-a?sync-next\.js$|return-then-getter-ticks\.js$|await-using-invalid-for-in\.js$/;
const CRASHES = /for \(await using [^;]*;[^;]*;/;
const PROGRAMS = 1500;
const SLOPPY: Options = {
  ecmaVersion: 'latest',
  allowReturnOutsideFunction: true,
  allowSuperOutsideMethod: true,
  allowNewTargetOutsideFunction: true,
  allowHashBang: true,
  checkPrivateFields: false,
};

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
/** V8 may name another expression of a long one that is not iterable (compat `modules.md`). */
const said = (text: string): string =>
  text.replace(/TypeError .* is not (?:a function|async iterable)/g, 'TypeError');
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

/** What else than insertions the rewrite made: the text without them, then the tree. */
const inserted = (source: string, text: string, options: Options): string | undefined =>
  withoutInsertions(text) === source ? treeDifference(source, text, options) : 'text';

/** Every distinct file of real packages: it compiles, and its tree is the source's. */
function* packageFiles(): Generator<[name: string, source: string]> {
  const seen = new Set<string>();
  for (const root of (process.env.RIFTY_JS_TREES ?? '').split(':').filter(Boolean))
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.[cm]?js$/.test(entry.name)) continue;
      const name = join(entry.parentPath, entry.name);
      const source = readFileSync(name, 'utf8');
      if (!asyncToken.test(source)) continue;
      const hash = createHash('sha1').update(source).digest();
      if (hash.readUInt32LE() % Number(parts) !== Number(part) || seen.has(hash.toString('hex')))
        continue;
      seen.add(hash.toString('hex'));
      yield [name, source];
    }
}
function checkFile(name: string, source: string): void {
  let options = SLOPPY;
  let parsed: ReturnType<typeof parseNotingAsync>;
  try {
    parsed = parseNotingAsync(source, options as never);
  } catch {
    options = { ...SLOPPY, sourceType: 'module' };
    try {
      parsed = parseNotingAsync(source, options as never);
    } catch {
      return; // no JavaScript: a template, JSX, a test of a parser
    }
  }
  const { wraps } = collectAsyncContextWraps(parsed.suspending, source);
  if (wraps.length === 0) return;
  report.rewritten++;
  const { body: text, columnShifts } = applyEdits(source, [wraps]);
  const moved = inserted(source, text, options);
  if (moved) report.differ.push(`${name}, tree ${moved}`);
  const places = placesDifference(source, text, options, withoutInsertions, (line, column) =>
    sourceColumn(columnShifts, line, column),
  );
  report.functions += places.functions;
  report.places += places.points;
  if (places.differ.length > 0)
    report.differ.push(`${name}, ${places.differ.length}: ${places.differ[0]}`);
  try {
    if (options.sourceType === 'module') new vm.SourceTextModule(text);
    else vm.compileFunction(text.replace(/^#!/, '//'));
  } catch (error) {
    try {
      if (options.sourceType === 'module') new vm.SourceTextModule(source);
      else vm.compileFunction(source.replace(/^#!/, '//'));
      report.differ.push(`${name}, ${String(error)}`);
    } catch {} // nor does the source
  }
}

const report = { rewritten: 0, known: 0, functions: 0, places: 0, differ: [] as string[] };
if (kind === 'trees') for (const [name, source] of packageFiles()) checkFile(name, source);
else
  for (const program of kind === 'programs' ? randomPrograms() : corpusPrograms()) {
    const rewritten = rewriteScript(program.source).source;
    if (rewritten === program.source) continue;
    report.rewritten++;
    const expected = await printed(program, program.source, 'source');
    // What V8 refuses has no tree; it must refuse both.
    const moved = expected.startsWith('threw SyntaxError')
      ? undefined
      : inserted(program.source, rewritten, SLOPPY);
    if (moved) report.differ.push(`${program.name}, tree ${moved}\n${program.source.slice(-1500)}`);
    for (const mode of ['rewritten', 'rewritten, with a store'] as const) {
      const actual = await printed(program, rewritten, mode);
      if (actual === expected) continue;
      if (KNOWN.test(program.name) || said(actual) === said(expected)) report.known++;
      else {
        const shown = kind === 'programs' ? `\n${program.source.split('\nover(')[1]}` : '';
        report.differ.push(`${program.name}, ${mode}${shown}\n  - ${expected}\n  + ${actual}`);
      }
      break;
    }
  }
process.stdout.write(JSON.stringify(report), () => process.exit(0));
