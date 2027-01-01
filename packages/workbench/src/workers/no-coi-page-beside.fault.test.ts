/**
 * The no-COI owner realm: the page's code (`runtime.eval`) beside a command (B12). The fault: the page's
 * answer, or its own work, goes on past an `await` and a timer while the command ends of itself or by
 * Stop. In Node the page is another process: the command waits for none of it, the page's work ends.
 * Boundary: owned async continuation → builtin context (`fault-classes.md`).
 */
import { spawnSync } from 'node:child_process';
import { setTimeout as hostTimeout } from 'node:timers';
import { dispatchToPort } from '@riftydev/net';
import { openProgramNet } from '@riftydev/net/internal/builtins';
import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { beforeAll, expect, it, vi } from 'vitest';
import { install, list } from './no-coi-owner-program.ts';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';

/** The network: `https://outside.test/` answers when told. The realm keeps the host's `fetch` from its load. */
const outside = vi.hoisted(() => {
  const waiting: (() => void)[] = [];
  const { fetch } = globalThis;
  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith('https://outside.test/')) return fetch(input, init);
    return new Promise((done) =>
      waiting.push(() =>
        done(Object.defineProperty(new Response('outside'), 'url', { value: url })),
      ),
    );
  };
  return waiting;
});

/** What `AsyncLocalStorage` asks of the frame it finds, which beside a page is the owner's: outside `run()`, each method. */
const STORES = `const { AsyncLocalStorage, AsyncResource } = process.getBuiltinModule('node:async_hooks'); const out = [];
const log = (name, run) => { try { out.push(name + ' ' + run()); } catch (error) { out.push(name + ' threw ' + error.message); } };
const a = new AsyncLocalStorage(), b = new AsyncLocalStorage({ defaultValue: 'd' });
log('fresh', () => [a.getStore(), b.getStore()]); log('disable', () => { a.disable(); return a.getStore(); }); log('twice', () => { a.disable(); return a.getStore(); });
log('run after', () => a.run(1, () => a.getStore())); log('left', () => a.getStore()); log('exit', () => a.exit(() => a.getStore()));
log('exit in run', () => a.run(2, () => [a.exit(() => a.getStore()), a.getStore()])); log('bind', () => a.run(3, () => AsyncLocalStorage.bind(() => a.getStore()))());
log('snapshot', () => a.run(4, () => AsyncLocalStorage.snapshot())(() => a.getStore())); log('snapshot bare', () => AsyncLocalStorage.snapshot()(() => a.getStore()));
log('resource', () => new AsyncResource('R').runInAsyncScope(() => a.getStore())); log('enterWith', () => { a.enterWith(5); return [a.getStore(), b.getStore()]; });
log('disable entered', () => { a.disable(); return a.getStore(); }); log('other stays', () => b.run(6, () => { a.disable(); return b.getStore(); }));
a.enterWith(7); setTimeout(() => { out.push('timer ' + a.getStore()); a.disable(); out.push('timer disabled ' + a.getStore()); TELL(out.join('|')); }, 2);`;
/** Live Node's, asked before the realm's `process` stands in for the host's. */
const NODE_STORES = spawnSync(process.execPath, ['-e', STORES.replace('TELL', 'console.log')], {
  encoding: 'utf8',
}).stdout;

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
  fs.writeFileSync('/page.txt', encode('ok'));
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

type Kind = 'interval' | 'timeout' | 'immediate';
/** A page's server whose answer a timer armed `where` ends, 600 ms on. */
async function pageServer(where: 'now' | 'await' | 'end', kind: Kind) {
  await evaluate(`const server = require('node:http').createServer((q, s) => {
  s.writeHead(200); s.write('head ');
  const arm = () => {
    if (${JSON.stringify(kind)} === 'timeout') return void s.setTimeout(600, () => s.end('tail'));
    const until = Date.now() + 600; const turn = () => void (Date.now() < until ? setImmediate(turn) : s.end('tail'));
    if (${JSON.stringify(kind)} === 'immediate') return turn();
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
  for (const kind of ['interval', 'timeout', 'immediate'] as const)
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

/**
 * The page's server and its own clients, each answer over a step of its own: a tick, a stream's, a timer's, an
 * `await`. `ask[name]()`: asks once, in the page's frame, and settles with the whole answer.
 */
const ANSWERS = `const http = require('node:http'), net = require('node:net');
const fs = require('node:fs'), zlib = require('node:zlib'), crypto = require('node:crypto');
const { Readable } = require('node:stream'), { AsyncResource } = require('node:async_hooks');
const ways = {
  'at once': (q, s) => s.end('ok'),
  "at a POST's end": (q, s) => { q.resume(); q.on('end', () => s.end('ok')); },
  'on a tick after a timer': (q, s) => setTimeout(() => process.nextTick(() => s.end('ok')), 1),
  'on ticks between immediates': (q, s) => { let n = 0; const go = () => (++n === 30 ? s.end('ok') : setImmediate(() => process.nextTick(go))); go(); },
  'piped': (q, s) => Readable.from(['o', 'k']).pipe(s),
  'written by a timer, ended by the write': (q, s) => setTimeout(() => s.write('o', () => s.end('k')), 1),
  'of a file read': (q, s) => fs.readFile('/page.txt', 'utf8', (e, text) => s.end(text)),
  'of a file awaited': async (q, s) => s.end(await fs.promises.readFile('/page.txt', 'utf8')),
  'of a file piped': (q, s) => fs.createReadStream('/page.txt').pipe(s),
  'inflated': (q, s) => zlib.inflate(zlib.deflateSync('ok'), (e, text) => s.end(text)),
  'after a count of its connections': (q, s) => server.getConnections(() => s.end('ok')),
  'after random bytes': (q, s) => crypto.randomBytes(8, () => s.end('ok')),
  'after awaits': async (q, s) => { let text = ''; for await (const c of q) text += c; await new Promise((r) => setImmediate(r)); s.end(text === 'x' ? 'ok' : text); },
};
const server = http.createServer((q, s) => ways[decodeURIComponent(q.url.slice(1))](q, s));
await new Promise((listening) => server.listen(0, listening));
const { port } = server.address();
const echo = net.createServer((c) => c.on('data', (d) => process.nextTick(() => c.write(d))));
await new Promise((listening) => echo.listen(0, listening));
const line = net.connect(echo.address().port);
await new Promise((up) => line.once('connect', up));
const ask = {
  'a message over an open socket': () => new Promise((done) => { line.once('data', (d) => done(String(d))); line.write('ok'); }),
};
globalThis.pageAsks = { port, ways: Object.keys(ways), ask: Object.fromEntries(Object.entries(ask).map(([name, run]) => [name, AsyncResource.bind(run)])) };
void 0`;
const WAYS = [
  'at once',
  "at a POST's end",
  'on a tick after a timer',
  'on ticks between immediates',
  'piped',
  'written by a timer, ended by the write',
  'of a file read',
  'of a file awaited',
  'of a file piped',
  'inflated',
  'after a count of its connections',
  'after random bytes',
  'after awaits',
  'a message over an open socket',
];
/** Ways to end, each telling `bye` from `'exit'`: from there on the command is a process that ends. */
const ENDS = {
  'of itself': '',
  'by exit()': 'process.exit(3);',
  'by a throw': "throw new Error('x');",
};

// The command's exit is its own: a tick, a stream's step or a turn of the page's work is refused by none of it.
it.each(WAYS.flatMap((way) => Object.keys(ENDS).map((end) => [way, end] as const)))(
  "the page's answer %s comes, asked as a command ends %s",
  async (way, end) => {
    await evaluate(ANSWERS);
    const page = (globalThis as unknown as { pageAsks: PageAsks }).pageAsks;
    const ask = async (): Promise<string> => {
      const own = page.ask[way];
      if (own) return own();
      const url = `http://localhost:${page.port}/${encodeURIComponent(way)}`;
      return (
        await dispatchToPort(page.port, new Request(url, { method: 'POST', body: 'x' }))
      ).text();
    };
    expect(await ask()).toBe('ok');
    fs.writeFileSync(
      '/project/main.cjs',
      encode(`process.on('exit', () => console.log('bye')); ${ENDS[end as keyof typeof ENDS]}`),
    );
    const answers: Promise<string>[] = [];
    for (let n = 0; n < 50; n++) {
      const ended = await runNoCoiProjectCommand(
        { project: { root: '/project' }, command: 'node main.cjs', cwd: '/project', env: {} },
        new AbortController().signal,
        {
          fs,
          flush: async () => 'memory',
          effects: () => 'unknown',
          openProgramNet,
          onOutput(chunk) {
            if (chunk.includes('bye')) answers.push(ask());
          },
        },
      );
      expect(ended.requiresTermination ?? false).toBe(false);
    }
    expect(answers).toHaveLength(50);
    // Physical: an answer that never comes is told by the time the others took, and more.
    const lost = Symbol('lost');
    const seen = await Promise.all(
      answers.map((answer) => Promise.race([answer, later(3000).then(() => lost)])),
    );
    expect(seen.filter((answer) => answer !== 'ok')).toEqual([]);
  },
  20_000,
);

interface PageAsks {
  readonly port: number;
  readonly ask: Readonly<Record<string, () => Promise<string>>>;
}

const run = (source: string, onOutput: (chunk: string) => void = () => {}) => {
  fs.writeFileSync('/project/main.cjs', encode(source));
  return runNoCoiProjectCommand(
    { project: { root: '/project' }, command: 'node main.cjs', cwd: '/project', env: {} },
    new AbortController().signal,
    { fs, flush: async () => 'memory', effects: () => 'unknown', openProgramNet, onOutput },
  );
};

// The other side of it: what a command asks for as it ends is refused still, a page with work of its own beside it.
it.each(Object.entries(ENDS))("a command's own steps are refused as it ends %s", async (_, end) => {
  await evaluate('globalThis.pageTicks = setInterval(() => process.nextTick(() => {}), 1); void 0');
  let stdout = '';
  await run(
    `const no = (name) => () => console.log('NO ' + name);
process.on('exit', () => {
  console.log('bye');
  process.nextTick(no('tick')); setImmediate(no('immediate')); setTimeout(no('timer'));
  Promise.resolve().then(() => process.nextTick(no('a tick of a job')));
  require('node:fs').readFile('main.cjs', no('pool'));
  require('node:stream').Readable.from(['x']).on('data', no('stream'));
}); ${end}`,
    (chunk) => {
      if (/bye|NO/.test(chunk)) stdout += chunk;
    },
  );
  await later(50);
  await evaluate('clearInterval(globalThis.pageTicks); void 0');
  expect(stdout).toBe('bye\n');
});

// One watcher a path, one poll an interval: of a process. The page is another.
it.each(['watchFile', 'watch'] as const)(
  'fs.%s of a file the page watches too holds the command until it changes',
  async (method) => {
    fs.writeFileSync('/project/cfg', encode('1'));
    const args = method === 'watchFile' ? "'/project/cfg', { interval: 20 }" : "'/project/cfg'";
    (globalThis as { pageSaw?: number }).pageSaw = 0;
    await evaluate(
      `globalThis.pageWatcher = require('node:fs').${method}(${args}, () => { globalThis.pageSaw++; }); void 0`,
    );
    let stdout = '';
    const ended = await run(
      `const fs = require('node:fs'); let seen = 0;
const watcher = fs.${method}(${args}, () => { if (seen++) return; console.log('saw'); ${method === 'watchFile' ? "fs.unwatchFile('/project/cfg')" : 'watcher.close()'}; });
console.log('up');`,
      (chunk) => {
        stdout += chunk;
        if (chunk.includes('up'))
          hostTimeout(() => fs.writeFileSync('/project/cfg', encode('22')), 100);
      },
    );
    expect({ exitCode: ended.exitCode, stdout }).toEqual({ exitCode: 0, stdout: 'up\nsaw\n' });
    // The command's end is no end of the page's.
    (globalThis as { pageSaw?: number }).pageSaw = 0;
    fs.writeFileSync('/project/cfg', encode('333'));
    await expect
      .poll(() => (globalThis as { pageSaw?: number }).pageSaw, { timeout: 3000 })
      .toBeGreaterThan(0);
    await evaluate(
      method === 'watchFile'
        ? "require('node:fs').unwatchFile('/project/cfg'); void 0"
        : 'globalThis.pageWatcher.close(); void 0',
    );
  },
  10_000,
);

it("a page's timer is cleared by its number where no frame of the page reaches", async () => {
  await evaluate(`globalThis.pageCount = 0; const id = +setInterval(() => { globalThis.pageCount++; }, 2);
const { port1, port2 } = new MessageChannel(); port2.onmessage = () => { clearInterval(id); globalThis.pageCleared = true; port2.close(); };
globalThis.pageClears = () => port1.postMessage(0); void 0`);
  const page = globalThis as unknown as {
    pageCount: number;
    pageCleared?: true;
    pageClears(): void;
  };
  await expect.poll(() => page.pageCount).toBeGreaterThan(2);
  page.pageClears();
  await expect.poll(() => page.pageCleared).toBe(true);
  const { pageCount } = page;
  await later(50);
  expect(page.pageCount).toBe(pageCount);
});

it.each([false, true])(
  "the page's answer that waits for the network holds no command (stopped: %s), and it ends after",
  async (stop) => {
    await evaluate(`const server = require('node:http').createServer(async (q, s) => { s.write('head '); s.end(await (await fetch('https://outside.test/')).text()); });
await new Promise((listening) => server.listen(0, listening)); globalThis.pagePort = server.address().port; void 0`);
    const at = (globalThis as unknown as { pagePort: number }).pagePort;
    const beside = command(stop);
    await beside.started;
    const answer = dispatchToPort(at, new Request(`http://localhost:${at}/`)).then((r) => r.text());
    await expect.poll(() => outside.length).toBe(1);
    expect(await beside.finish()).toEqual({
      exitCode: stop ? 130 : 0,
      stdout: stop ? 'up\n' : 'up\n[]\n',
      retire: false,
      early: true,
    });
    outside.pop()?.();
    expect(await answer).toBe('head outside');
  },
  10_000,
);

// Called where no frame of the page is: a pool's or a driver's callback. No program has read `AsyncLocalStorage`.
it.each([false, true])(
  "what the page's AsyncResource runs during a command is the page's (stopped: %s)",
  async (stop) => {
    await evaluate(`globalThis.pageRan = undefined;
globalThis.pageBound = require('node:async_hooks').AsyncResource.bind(() => setTimeout(() => { globalThis.pageRan = true; }, 600)); void 0`);
    const page = globalThis as unknown as { pageRan?: true; pageBound(): void };
    const beside = command(stop);
    await beside.started;
    page.pageBound();
    expect(await beside.finish()).toMatchObject({ retire: false, early: true });
    expect(page.pageRan).toBeUndefined();
    await expect.poll(() => page.pageRan, { timeout: 2000 }).toBe(true);
  },
  10_000,
);

it('fs.watch of a directory the page begins to watch during a command holds that command', async () => {
  fs.mkdirSync('/project/watched', { recursive: true });
  let stdout = '';
  let up = (): void => {};
  const started = new Promise<void>((done) => {
    up = done;
  });
  const ran = run(
    `console.log('up'); const until = setInterval(() => { if (!require('node:fs').existsSync('/project/watches')) return; clearInterval(until);
const watcher = require('node:fs').watch('/project/watched', () => { console.log('saw'); watcher.close(); }); }, 5);`,
    (chunk) => {
      stdout += chunk;
      if (chunk.includes('up')) up();
    },
  );
  await started;
  await evaluate(
    "globalThis.pageWatcher = process.getBuiltinModule('node:fs').watch('/project/watched', () => {}); void 0",
  );
  fs.writeFileSync('/project/watches', encode(''));
  await later(200);
  fs.writeFileSync('/project/watched/file', encode('x'));
  expect((await ran).exitCode).toBe(0);
  await evaluate('globalThis.pageWatcher.close(); void 0');
  expect(stdout).toBe('up\nsaw\n');
}, 10_000);

it.each(['q', 's'] as const)(
  "what the page does as a client leaves (%s.on('close')) holds no command",
  async (side) => {
    await evaluate(`const server = require('node:http').createServer((q, s) => { s.write('head'); ${side}.on('close', () => { globalThis.pageHeard = true; globalThis.pageBeat = setInterval(() => {}, 50); }); });
await new Promise((listening) => server.listen(0, listening)); globalThis.pageHeard = false; globalThis.pagePort = server.address().port; void 0`);
    const page = globalThis as unknown as { pagePort: number; pageHeard: boolean };
    const beside = command(false);
    await beside.started;
    const client = new AbortController();
    const url = `http://localhost:${page.pagePort}/`;
    const answer = await dispatchToPort(page.pagePort, new Request(url, { signal: client.signal }));
    const reader = (answer.body as ReadableStream<Uint8Array>).getReader();
    await reader.read();
    client.abort();
    await reader.cancel().catch(() => {});
    await expect.poll(() => page.pageHeard).toBe(true);
    expect(await beside.finish()).toMatchObject({ exitCode: 0, retire: false, early: true });
    await evaluate('clearInterval(globalThis.pageBeat); void 0');
  },
  10_000,
);

// Numbers are the realm's, as with one process: each side clears by number its own timers, fired ones too.
it('a command and the page that keep their timers by number clear none of the other', async () => {
  await evaluate(`const pending = {}; globalThis.pageAnswers = { asked: 0, ok: 0 };
globalThis.pageLater = (ms, run) => { const timer = setTimeout(() => { delete pending[timer]; run(); }, ms); pending[timer] = true; return Number(timer); };
let last; globalThis.pageDebounce = setInterval(() => { clearTimeout(last); last = Number(setTimeout(() => {}, 5)); }, 20);
const server = require('node:http').createServer((q, s) => { pageAnswers.asked++; pageLater(200, () => { pageAnswers.ok++; s.end('ok'); }); });
await new Promise((listening) => server.listen(0, listening)); globalThis.pagePort = server.address().port; void 0`);
  const page = globalThis as unknown as { pagePort: number };
  let stdout = '';
  let up = (): void => {};
  const started = new Promise<void>((done) => {
    up = done;
  });
  const ran = run(
    `let last, fired = 0; const own = []; for (let n = 0; n < 40; n++) own.push(Number(setTimeout(() => { fired++; }, 600)));
console.log('up'); let n = 0;
const every = setInterval(() => { clearInterval(last); last = Number(setTimeout(() => {}, 5)); if (++n === 30) { clearInterval(every); setTimeout(() => console.log('fired ' + fired), 200); } }, 20);`,
    (chunk) => {
      stdout += chunk;
      if (chunk.includes('up')) up();
    },
  );
  await started;
  const answers: Promise<string>[] = [];
  const lost = Symbol('lost');
  for (let n = 0; n < 25; n++) {
    const url = `http://localhost:${page.pagePort}/`;
    answers.push(dispatchToPort(page.pagePort, new Request(url)).then((answer) => answer.text()));
    await later(20);
  }
  const seen = await Promise.all(
    answers.map((answer) => Promise.race([answer, later(2000).then(() => lost)])),
  );
  expect(seen.filter((answer) => answer !== 'ok')).toEqual([]);
  expect((await ran).exitCode).toBe(0);
  await evaluate('clearInterval(globalThis.pageDebounce); void 0');
  expect(stdout).toBe('up\nfired 40\n');
}, 10_000);

it("a page's Timeout is the one object it was: ref, unref, refresh, its number, close", async () => {
  const state: { fired: string[]; numbers?: number[]; refs?: boolean[] } = { fired: [] };
  (globalThis as { pageState?: object }).pageState = state;
  await evaluate(`const state = globalThis.pageState; const say = (name) => () => state.fired.push(name);
const kept = setTimeout(say('refreshed'), 40); const closed = setTimeout(say('NO closed'), 30); const every = setInterval(say('NO interval'), 30);
const immediate = setImmediate(say('NO immediate')); setImmediate(say('immediate'));
state.refs = [kept.hasRef(), kept.unref().hasRef(), kept.ref().hasRef()]; state.numbers = [+kept, +closed, Number(every)];
clearImmediate(immediate); closed.close(); clearInterval(String(+every)); setTimeout(() => kept.refresh(), 20); void 0`);
  const beside = command(false);
  await beside.started;
  expect(await beside.finish()).toMatchObject({ exitCode: 0, retire: false, early: true });
  await expect.poll(() => state.fired.join()).toBe('immediate,refreshed');
  await later(50);
  expect(state.fired.join()).toBe('immediate,refreshed');
  expect(state.refs).toEqual([true, false, true]);
  expect(new Set(state.numbers).size).toBe(3);
});

// Of another process in Node: no command's end takes off what the page put on, and its answers go on through it.
it('what the page puts over Promise.prototype.then during a command stays after it, and answers through it', async () => {
  await evaluate(`const server = require('node:http').createServer((q, s) => { let n = 0; const step = () => Promise.resolve().then(() => { s.write('x'); if (++n === 6) s.end('|'); else setTimeout(step, 40); }); step(); });
await new Promise((listening) => server.listen(0, listening)); globalThis.pagePort = server.address().port; void 0`);
  const page = globalThis as unknown as { pagePort: number; pageThens: number };
  const { then } = Promise.prototype;
  const beside = command(false);
  await beside.started;
  await evaluate(`globalThis.pageThens = 0; const { then } = Promise.prototype;
Promise.prototype.then = function (...args) { globalThis.pageThens++; return Reflect.apply(then, this, args); }; void 0`);
  const patched = Promise.prototype.then;
  const url = `http://localhost:${page.pagePort}/`;
  const answer = dispatchToPort(page.pagePort, new Request(url)).then((got) => got.text());
  expect(await beside.finish()).toMatchObject({ exitCode: 0, retire: false, early: true });
  const kept = Promise.prototype.then === patched;
  const before = page.pageThens;
  const text = await answer;
  const after = page.pageThens;
  Promise.prototype.then = then;
  expect({ kept, text, through: after > before }).toEqual({
    kept: true,
    text: 'xxxxxx|',
    through: true,
  });
});

it("every method of AsyncLocalStorage answers as Node's beside the page, in a command and in the page", async () => {
  expect(NODE_STORES).toContain('disable undefined|twice undefined');
  await evaluate('void 0');
  let stdout = '';
  const ended = await run(STORES.replace('TELL', 'console.log'), (chunk) => {
    stdout += chunk;
  });
  expect({ exitCode: ended.exitCode, stdout }).toEqual({ exitCode: 0, stdout: NODE_STORES });
  const page = globalThis as unknown as { pageTold?: string };
  await evaluate(`${STORES.replace('TELL', '((text) => { globalThis.pageTold = text; })')} void 0`);
  await expect.poll(() => page.pageTold).toBe(NODE_STORES.trimEnd());
});
