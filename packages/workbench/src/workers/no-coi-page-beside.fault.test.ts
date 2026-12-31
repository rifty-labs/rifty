/**
 * The no-COI owner realm: the page's code (`runtime.eval`) beside a command (B12). The fault: the page's
 * answer, or its own work, goes on past an `await` and a timer while the command ends of itself or by
 * Stop. In Node the page is another process: the command waits for none of it, the page's work ends.
 * Boundary: owned async continuation → builtin context (`fault-classes.md`).
 */
import { setTimeout as hostTimeout } from 'node:timers';
import { dispatchToPort } from '@riftydev/net';
import { openProgramNet } from '@riftydev/net/internal/builtins';
import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { install, list } from './no-coi-owner-program.ts';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';

const fs = new MemoryFsSync();
const encode = (text: string) => new TextEncoder().encode(text);
let evaluate: (code: string) => Promise<unknown>;
beforeAll(() => {
  // The Worker's own event target, which a Node host has not.
  const target = new EventTarget();
  for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent'] as const)
    (globalThis as Record<string, unknown>)[name] ??= target[name].bind(target);
  fs.mkdirSync('/project', { recursive: true });
  setSyncMirror(fs);
  const { runtime } = install(list);
  evaluate = async (code) => {
    const result = await runtime.evaluate({ id: 1, code }, () => {});
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result;
  };
});

const later = (ms: number) => new Promise((done) => hostTimeout(done, ms));

/** A command that runs until `finish`: its status, output, whether the realm goes, and whether it ended at once. */
function command(stop: boolean, source = stop ? STOPPED : WAITS) {
  fs.rmSync('/project/go', { force: true });
  fs.writeFileSync('/project/main.cjs', encode(source));
  let stdout = '';
  let up = (): void => {};
  const started = new Promise<void>((done) => {
    up = done;
  });
  const controller = new AbortController();
  const ran = runNoCoiProjectCommand(
    { project: { root: '/project' }, command: 'node main.cjs', cwd: '/project', env: {} },
    controller.signal,
    {
      fs,
      flush: async () => 'memory',
      effects: () => 'unknown',
      openProgramNet,
      onOutput(chunk, stream) {
        if (stream === 'stdout') stdout += chunk;
        if (stdout.includes('up')) up();
      },
    },
  );
  const finish = async () => {
    const from = performance.now();
    // Ctrl-C after its first output: once its entry has settled, as Node's would have.
    if (stop) await later(20).then(() => controller.abort());
    else fs.writeFileSync('/project/go', encode(''));
    // Physical: the command's own end takes ~10 ms; the page's work goes on 600 ms and more.
    const result = await Promise.race([ran, later(2000).then(() => 'holds' as const)]);
    if (result === 'holds') return { held: true };
    return {
      exitCode: result.exitCode,
      stdout,
      retire: result.requiresTermination === true,
      early: performance.now() - from < 300,
    };
  };
  return { started, finish };
}

/** A page's server whose answer a timer armed `where` ends, 600 ms on. */
async function pageServer(where: 'now' | 'await' | 'end', kind: 'interval' | 'timeout') {
  await evaluate(`const server = require('node:http').createServer((q, s) => {
  s.writeHead(200); s.write('head ');
  const arm = () => {
    if (${JSON.stringify(kind)} === 'timeout') return void s.setTimeout(600, () => s.end('tail'));
    let n = 0; const t = setInterval(() => { if (++n < 6) return void s.write('x'); clearInterval(t); s.end(' tail'); }, 100);
  };
  const where = ${JSON.stringify(where)};
  if (where === 'now') arm(); else if (where === 'await') (async () => { await null; arm(); })(); else { q.on('end', arm); q.resume(); }
});
await new Promise((listening) => server.listen(0, listening));
globalThis.pagePort = server.address().port; void 0`);
  return (globalThis as { pagePort?: number }).pagePort as number;
}

/** Ends once `go` is there, with what holds it then. */
const WAITS = `console.log('up'); const wait = setInterval(() => {
  if (!require('node:fs').existsSync('go')) return;
  clearInterval(wait);
  setImmediate(() => console.log(JSON.stringify(process.getActiveResourcesInfo())));
}, 5);`;
const STOPPED = `console.log('up'); setInterval(() => {}, 1000);`;

for (const where of ['now', 'await', 'end'] as const)
  for (const kind of ['interval', 'timeout'] as const)
    it.each([false, true])(
      `the page's answer under a ${kind} armed ${where} holds no command (stopped: %s), and it ends after`,
      async (stop) => {
        const at = await pageServer(where, kind);
        const run = command(stop);
        await run.started;
        const answer = await dispatchToPort(at, new Request(`http://localhost:${at}/`));
        const reader = (answer.body as ReadableStream<Uint8Array>).getReader();
        const decoder = new TextDecoder();
        let body = decoder.decode((await reader.read()).value);
        const rest = (async () => {
          for (let read = await reader.read(); !read.done; read = await reader.read())
            body += decoder.decode(read.value);
          return body;
        })();
        expect(await run.finish()).toEqual({
          exitCode: stop ? 130 : 0,
          stdout: stop ? 'up\n' : 'up\n[]\n',
          retire: false,
          early: true,
        });
        expect(await rest).toBe(kind === 'interval' ? 'head xxxxx tail' : 'head tail');
      },
      10_000,
    );

for (const where of ['now', 'await'] as const)
  it.each([false, true])(
    `the page's own work from before a command, ${where === 'now' ? 'an interval' : 'a timer after each await'}, holds none of it (stopped: %s), and goes on`,
    async (stop) => {
      // An object of before: a global the page adds during a command goes with the command's globals.
      const state: { done?: boolean } = {};
      (globalThis as { pageState?: object }).pageState = state;
      await evaluate(`const state = globalThis.pageState; const end = Date.now() + 2000;
${
  where === 'now'
    ? 'const t = setInterval(() => { if (Date.now() < end) return; clearInterval(t); state.done = true; }, 50);'
    : '(async () => { while (Date.now() < end) await new Promise((r) => setTimeout(r, 50)); state.done = true; })();'
} void 0`);
      const run = command(stop);
      await run.started;
      expect(await run.finish()).toEqual({
        exitCode: stop ? 130 : 0,
        stdout: stop ? 'up\n' : 'up\n[]\n',
        retire: false,
        early: true,
      });
      expect(state.done).toBeUndefined();
      await later(2500);
      expect(state.done).toBe(true);
    },
    10_000,
  );

// Its socket is the command's, whoever serves it: it holds the command until the page's answer ends.
it("the command's own request to the page's server holds it until answered", async () => {
  const at = await pageServer('now', 'interval');
  const asks = `require('node:http').get({ port: ${at}, agent: false }, (r) => {
  let text = ''; r.on('data', (d) => { text += d; }); r.on('end', () => console.log(text));
}); console.log('up');`;
  const run = command(false, asks);
  await run.started;
  expect(await run.finish()).toEqual({
    exitCode: 0,
    stdout: 'up\nhead xxxxx tail\n',
    retire: false,
    early: false,
  });
});
