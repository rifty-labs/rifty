/**
 * The page's first `runtime.eval` turns the async frames on (ADR-0748 §2). The fault: it comes while a command
 * runs, and the command's promises, generators and timers begun before it go on after it. In Node nothing of the
 * command hears of the page. A realm has one first eval, so this file has one.
 */
import { spawnSync } from 'node:child_process';
import { setTimeout as hostTimeout } from 'node:timers';
import { openProgramNet } from '@riftydev/net/internal/builtins';
import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { install, list } from './no-coi-owner-program.ts';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';

/** `go` comes between what it has begun and what that leads to. No tick: a Node host's realm runs one behind the jobs. */
const COMMAND = `const log = []; const say = (x) => log.push(x);
let go; const gone = new Promise((done) => { go = done; });
async function* numbers() { yield 1; await gone; yield 2; }
(async () => { say('before await'); await gone; say('after await'); await null; say('after the next'); })();
Promise.all([gone, 1]).then(() => say('all')); gone.then(() => say('then')).finally(() => say('finally'));
(async () => { for await (const n of numbers()) say('yielded ' + n); })();
const every = setInterval(() => {
  if (!require('node:fs').existsSync('go')) return;
  clearInterval(every); go();
  queueMicrotask(() => say('microtask')); setImmediate(() => say('immediate'));
  setTimeout(() => say('timer'), 5);
  (async () => { try { await Promise.all([(async () => { await null; throw new Error('x'); })()]); } catch (error) { say(error.message); } })();
}, 2);
console.log('up');
process.on('exit', () => console.log(log.join()));`;

it('a command the first eval of the page comes upon goes on as in Node', async () => {
  const node = spawnSync(
    process.execPath,
    ['-e', `setTimeout(() => require('node:fs').existsSync = () => true, 20); ${COMMAND}`],
    { encoding: 'utf8' },
  );
  const target = new EventTarget();
  for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent'] as const)
    (globalThis as Record<string, unknown>)[name] ??= target[name].bind(target);
  const fs = new MemoryFsSync();
  const encode = (text: string) => new TextEncoder().encode(text);
  fs.mkdirSync('/project', { recursive: true });
  setSyncMirror(fs);
  const { runtime } = install(list);
  const evaluate = (code: string) => runtime.evaluate({ id: 1, code }, () => {});
  const run = (source: string, onOutput: (chunk: string) => void) => {
    fs.writeFileSync('/project/main.cjs', encode(source));
    return runNoCoiProjectCommand(
      { project: { root: '/project' }, command: 'node main.cjs', cwd: '/project', env: {} },
      new AbortController().signal,
      { fs, flush: async () => 'memory', effects: () => 'unknown', openProgramNet, onOutput },
    );
  };
  const engineThen = Promise.prototype.then;
  let stdout = '';
  let up = (): void => {};
  const started = new Promise<void>((done) => {
    up = done;
  });
  const ran = run(COMMAND, (chunk) => {
    stdout += chunk;
    if (chunk.includes('up')) up();
  });
  await started;
  expect(Promise.prototype.then).toBe(engineThen); // a command beside no page runs as without one
  // The first throws: the page is there all the same.
  expect((await evaluate("throw new Error('the page')")).ok).toBe(false);
  const state: { beats: number } = { beats: 0 };
  (globalThis as { pageState?: object }).pageState = state;
  await evaluate(
    'const s = globalThis.pageState; globalThis.beat = setInterval(() => s.beats++, 5); void 0',
  );
  fs.writeFileSync('/project/go', encode(''));
  expect((await ran).exitCode).toBe(0);
  expect(stdout).toBe(node.stdout);
  const { beats } = state;
  await new Promise((done) => hostTimeout(done, 50));
  expect(state.beats).toBeGreaterThan(beats); // held nothing, and goes on
}, 20_000);
