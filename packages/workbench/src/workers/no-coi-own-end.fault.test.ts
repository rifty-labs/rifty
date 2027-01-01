/**
 * A command that ends of itself beside an open answer of the page (ADR-0748 §3). On main that answer held it, so it
 * had no such end. Work nobody knows the owner of may be what the answer goes on by: a step that runs at once goes
 * on, the Worker stays; what could run later than the command goes with it, and the Worker is replaced. Each row is
 * a realm of its own.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

interface Row {
  /** The page's answer, `s`. */
  readonly answer: string;
  readonly command: string;
  /** How often, one after another. */
  readonly times?: number;
  /** ms the answer may take, and a wait after it. */
  readonly after?: number;
  readonly evaluates?: false;
}
interface Seen {
  readonly codes: number[];
  readonly replaced: boolean;
  readonly answers: string[];
  /** The command waited for the answer. */
  readonly waited: boolean;
  /** When the command's file came, each against the answer it ran beside. */
  readonly file: 'before the answer closed' | 'after' | 'never';
}

function run({ answer, command, times = 1, after = 400, evaluates }: Row): Seen {
  const code = `import { dispatchToPort } from '@riftydev/net';
import { openProgramNet } from '@riftydev/net/internal/builtins';
import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { install, list } from './src/workers/no-coi-owner-program.ts';
import { runNoCoiProjectCommand } from './src/workers/no-coi-project-command.ts';
const later = globalThis.setTimeout.bind(globalThis), write = process.stdout.write.bind(process.stdout), exit = process.exit.bind(process);
const sleep = (ms) => new Promise((done) => later(done, ms));
const target = new EventTarget();
for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent']) globalThis[name] ??= target[name].bind(target);
const fs = new MemoryFsSync(); fs.mkdirSync('/project', { recursive: true }); setSyncMirror(fs);
const { runtime } = install(list);
if (${evaluates !== false}) await runtime.evaluate({ id: 1, code: ${JSON.stringify(`const server = require('node:http').createServer((q, s) => { ${answer} }); await new Promise((up) => server.listen(0, up)); globalThis.pagePort = server.address().port; void 0`)} }, () => {});
fs.writeFileSync('/project/main.cjs', new TextEncoder().encode(${JSON.stringify(command)}));
const has = () => { try { fs.statSync('/project/made'); return true; } catch { return false; } };
const codes = [], answers = []; let replaced = false, waited = false, file = 'never';
for (let n = 0; n < ${times} && !replaced; n++) {
  let up; const started = new Promise((done) => { up = done; });
  const ran = runNoCoiProjectCommand({ project: { root: '/project' }, command: 'node main.cjs', cwd: '/project', env: {} }, new AbortController().signal,
    { fs, flush: async () => 'memory', effects: () => 'unknown', openProgramNet, onOutput() { up(); } });
  await started; let body = '', closed = globalThis.pagePort === undefined, reader;
  if (!closed) {
    reader = (await dispatchToPort(globalThis.pagePort, new Request('http://localhost:' + globalThis.pagePort + '/'))).body.getReader();
    const decoder = new TextDecoder();
    void (async () => { for (let read = await reader.read(); !read.done; read = await reader.read()) body += decoder.decode(read.value); closed = true; })();
  }
  const result = await ran; codes.push(result.exitCode); replaced = result.requiresTermination === true; waited ||= closed && globalThis.pagePort !== undefined;
  for (let n = 0; n < 150 && !closed && !replaced; n++) { await sleep(10); if (has() && !closed && file === 'never') file = 'before the answer closed'; }
  answers.push(closed ? body : body + ' open');
}
await sleep(${after}); if (has() && file === 'never') file = 'after';
write(JSON.stringify({ codes, replaced, answers, waited, file })); exit(0);`;
  const child = spawnSync(
    fileURLToPath(new URL('../../../../node_modules/.bin/tsx', import.meta.url)),
    ['--input-type=module', '--eval', code],
    { cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8' },
  );
  if (child.stdout === '') throw new Error(child.stderr);
  return JSON.parse(child.stdout);
}

const SHORT = "console.log('up'); setTimeout(() => {}, 40);";
/** Armed where no frame tells whose it is, and holding nothing: main cut it at the command's end. */
const LEAVES = (ms: number) => `console.log('up'); const { port1, port2 } = new MessageChannel();
port2.onmessage = () => { port2.close(); setTimeout(() => require('node:fs').writeFileSync('/project/made', ''), ${ms}).unref(); }; port1.postMessage(0);
setTimeout(() => {}, 40);`;
/** Its chunks are made in the page's frame and written in none. */
const piped = (
  step: number,
) => `let n = 0; new ReadableStream({ start(c) { const t = setInterval(() => { if (++n * ${step} > 200) { clearInterval(t); c.close(); } else c.enqueue('x'); }, ${step}); } })
.pipeTo(new WritableStream({ write(c) { s.write(c); }, close() { s.end('|'); } }));`;
/** An answer of 400 ms over the page's own timer. */
const OPEN = "s.write('h'); setTimeout(() => s.end('|'), 400);";

it.each([2, 10, 25, 60])(
  'an answer piped through web streams, %i ms a chunk, is whole beside commands that end of themselves',
  (step) => {
    const { answers, ...seen } = run({ answer: piped(step), command: SHORT, times: 10 });
    expect(seen).toEqual({
      codes: Array(10).fill(0),
      replaced: false,
      waited: false,
      file: 'never',
    });
    expect(answers.filter((text) => !/^x+\|$/.test(text))).toEqual([]);
  },
  60_000,
);

/** The chunk is written by a timer that holds nothing, armed in no frame. */
const BY_UNREF_TIMER = `s.write('h'); const { port1, port2 } = new MessageChannel();
port2.onmessage = () => { port2.close(); setTimeout(() => s.end('|'), 300).unref(); }; port1.postMessage(0);`;

// Declared (compat process.md).
it("an answer of the page that an unref'd timer in no frame carries on: the Worker is replaced", () => {
  expect(run({ answer: BY_UNREF_TIMER, command: SHORT })).toEqual({
    codes: [0],
    replaced: true,
    answers: ['h open'],
    waited: false,
    file: 'never',
  });
});

it.each([
  ['an open answer', OPEN],
  ['an answer that never closes', "s.write('h');"],
])('beside %s no timer of the command in no frame outlives it', (_, answer) => {
  const { file, replaced } = run({ answer, command: LEAVES(150) });
  expect({ file, replaced }).toEqual({ file: 'never', replaced: true });
});

it.each([
  ['beside no page', { answer: '', evaluates: false }],
  ['beside a page whose answers are all closed', { answer: "s.end('|');" }],
] as const)('%s it does not outlive the command', (_, page) => {
  const seen = run({ ...page, command: LEAVES(150), after: 400 });
  expect({ codes: seen.codes, replaced: seen.replaced, file: seen.file }).toEqual({
    codes: [0],
    replaced: false,
    file: 'never',
  });
});
