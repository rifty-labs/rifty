/**
 * A program that froze `Promise` before the page's first `runtime.eval`: the frames that eval turns on (ADR-0748
 * §2) find slots they cannot wrap. The eval runs all the same, and its timers hold no command.
 */
import { openProgramNet } from '@riftydev/net/internal/builtins';
import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { install, list } from './no-coi-owner-program.ts';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';

it('the first eval runs in a realm whose Promise a command froze', async () => {
  const target = new EventTarget();
  for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent'] as const)
    (globalThis as Record<string, unknown>)[name] ??= target[name].bind(target);
  const fs = new MemoryFsSync();
  fs.mkdirSync('/project', { recursive: true });
  setSyncMirror(fs);
  const { runtime } = install(list);
  const run = (source: string) => {
    fs.writeFileSync('/project/main.cjs', new TextEncoder().encode(source));
    return runNoCoiProjectCommand(
      { project: { root: '/project' }, command: 'node main.cjs', cwd: '/project', env: {} },
      new AbortController().signal,
      { fs, flush: async () => 'memory', effects: () => 'unknown', openProgramNet, onOutput() {} },
    );
  };
  const froze = await run('Object.freeze(Promise); Object.freeze(Promise.prototype);');
  expect({ exitCode: froze.exitCode, retire: froze.requiresTermination ?? false }).toEqual({
    exitCode: 0,
    retire: false,
  });
  const post = () => {};
  const code = 'await null; globalThis.pageBeat = setInterval(() => {}, 50); void 0';
  expect(await runtime.evaluate({ id: 1, code }, post)).toMatchObject({ ok: true });
  expect((await run('setTimeout(() => {}, 1);')).exitCode).toBe(0);
  expect(
    await runtime.evaluate({ id: 2, code: 'clearInterval(globalThis.pageBeat); void 0' }, post),
  ).toMatchObject({ ok: true });
}, 10_000);
