import { setTimeout as hostTimeout } from 'node:timers';
import { realmRecord } from '@riftydev/io';
import { globalProcessManager } from '@riftydev/kernel';
import { spawn } from '@riftydev/runtime-js/builtins/child_process';
import { writeFile } from '@riftydev/runtime-js/builtins/fs';
import { installProcessGlobals, riftyProcess } from '@riftydev/runtime-js/builtins/process';
import {
  clearInterval,
  setTimeout as realmTimeout,
  setInterval,
} from '@riftydev/runtime-js/builtins/timers';
import { activeRefs } from '@riftydev/runtime-js/internal';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { openNoCoiInvocationScope } from './no-coi-invocation-scope.ts';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import '@riftydev/runtime-js';

// ADR-0445 in-process host: the no-COI toolchain realm's active process is the
// shared `riftyProcess` (runtime-js worker entry `installProcessGlobals`). Its
// terminal ends the invocation's loop as Node's process ends: status from the
// terminal, no later callback of that process runs, the next invocation is clean.
// Node v24.16.0: `setTimeout(write, 20 | 0); process.exit(3)` → status 3, no write;
// a throwing `uncaughtException` listener → status 7, no write; a no-listener
// entry throw → its stack on stderr (fd 2, past a patched process.stderr.write),
// status 1 (an 'exit' listener's exitCode wins; a later microtask's does not),
// no write, also for a 0 ms timer queued before it.

const nativeProcess = Object.getOwnPropertyDescriptor(globalThis, 'process');

beforeAll(() => {
  installProcessGlobals();
});

afterEach(() => {
  if (nativeProcess) Object.defineProperty(globalThis, 'process', nativeProcess);
  resetSyncMirror();
});

function fixture(files: Record<string, string>) {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/project', { recursive: true });
  fs.loadFixture(files);
  setSyncMirror(fs);
  Object.defineProperty(globalThis, 'process', {
    configurable: true,
    writable: true, // As the realm's own: a same-realm child's turn puts its process there.
    value: riftyProcess,
  });
  /** `stop`: aborted at the first output. */
  const run = async (command: string, stop?: AbortController) => {
    let stdout = '';
    let stderr = '';
    const result = await runNoCoiProjectCommand(
      { project: { root: '/project' }, command, cwd: '/project', env: {} },
      (stop ?? new AbortController()).signal,
      {
        fs,
        flush: async () => 'memory',
        effects: () => 'unknown',
        onOutput(chunk, stream) {
          if (stop) hostTimeout(() => stop.abort(), 0);
          if (stream === 'stdout') stdout += chunk;
          else stderr += chunk;
        },
      },
    );
    return { ...result, stdout, stderr };
  };
  return { fs, run };
}

// `node:timers` = the realm's timer globals (`installTimerGlobals`) under Node vitest.
const LATE_WRITE =
  "require('node:timers').setTimeout(() => require('node:fs').writeFileSync('/project/late.txt', 'late'), 20);";
const NEXT_WRITE =
  "require('node:timers').setTimeout(() => require('node:fs').writeFileSync('/project/late.txt', 'late'), 0);";

describe('no-COI command process terminal (ADR-0445)', () => {
  it('ends the loop at process.exit: its status, no later timer effect', async () => {
    const { fs, run } = fixture({
      '/project/exit.cjs': `${LATE_WRITE}\nprocess.exit(3);`,
      '/project/ok.cjs': "console.log('next');",
    });

    expect(await run('node exit.cjs')).toMatchObject({ status: 'exited', exitCode: 3 });
    await run('sleep 0.05');
    expect(fs.existsSync('/project/late.txt')).toBe(false);
    expect(await run('node ok.cjs')).toMatchObject({ exitCode: 0, stdout: 'next\n' });
  });

  it('its end takes a killed child it has not heard of, which holds the loop and is in no snapshot (ADR-0749)', async () => {
    fixture({
      '/project/kid.cjs':
        "process.stdout.write('up'); require('node:timers').setInterval(() => {}, 1000);",
    });
    const held = activeRefs();
    const scope = openNoCoiInvocationScope();
    const kid = spawn('node', ['/project/kid.cjs']);
    await new Promise((resolve) => kid.stdout.once('data', resolve));
    expect(globalProcessManager.signal(kid.pid, 'SIGTERM')).toBe('ok');
    expect(globalProcessManager.signal(kid.pid, null)).toBe('ok');
    // Its stdin is open until its 'exit': a write is no error of the program's.
    const wrote = await new Promise((resolve) => kid.stdin.write('x', resolve));
    expect([wrote ?? null, globalProcessManager.signal(kid.pid, null)]).toEqual([null, 'ok']);
    scope.killChildren();
    expect([globalProcessManager.signal(kid.pid, null), activeRefs()]).toEqual(['ESRCH', held]);
    scope.end();
  });

  it.each(['process.exit(0)', 'socket.unref()'])(
    'closes the UDP socket a program leaves at %s: the next one starts, its port is free',
    async (end) => {
      const { run } = fixture({
        '/project/leave.cjs': `const socket = require('node:dgram').createSocket('udp4');
socket.send('x', 8125, () => { require('node:fs').writeFileSync('port', String(socket.address().port)); ${end}; });`,
        '/project/next.cjs': `const socket = require('node:dgram').createSocket('udp4');
socket.send('x', Number(require('node:fs').readFileSync('port', 'utf8')), (...args) => { console.log(...args); socket.close(); });`,
      });
      expect(await run('node leave.cjs && node next.cjs')).toMatchObject({
        exitCode: 0,
        stdout: 'null 1\n',
        stderr: '',
      });
      expect(activeRefs()).toBe(0);
    },
  );

  it('the `Date` header of a later program is of its own second', async () => {
    await import('@riftydev/net/register-builtins');
    const { run } = fixture({
      '/project/date.cjs': `const { ServerResponse } = require('node:http');
const { setTimeout } = require('node:timers');
const date = () => {
  const response = new ServerResponse({ method: 'GET', httpVersionMajor: 1, httpVersionMinor: 1 });
  response.writeHead(200);
  return /Date: (.*)\\r/.exec(response._header)[1];
};
const first = process.argv[2];
if (first === undefined) console.log(date());
// The header's own timer ends a second, now and then behind the clock (Node's too): a header that stands
// for good never ends this.
else (function next() {
  if (date() === first) setTimeout(next, 10);
  else console.log('moves');
})();`,
    });
    // The worker's own globals: a program's end clears what it armed.
    const native = globalThis.setTimeout;
    globalThis.setTimeout = realmTimeout as unknown as typeof native;
    try {
      const { stdout } = await run('node date.cjs');
      expect(await run(`node date.cjs '${stdout.trim()}'`)).toMatchObject({
        exitCode: 0,
        stdout: 'moves\n',
        stderr: '',
      });
    } finally {
      globalThis.setTimeout = native;
    }
  });

  // Each program is a process of its own (Node): the next one is not measured by it, and may measure itself.
  it.each(['', 'process.exit(0);', "process.on('uncaughtException', () => {}); null.x;"])(
    'a measurement of coverage ends with its program: %s',
    async (end) => {
      const measure = `const { Session } = require('node:inspector');
const session = new Session();
session.connect();
for (const method of ['Profiler.enable', 'Profiler.startPreciseCoverage'])
  session.post(method, { callCount: true, detailed: true }, (error) => console.log(error));
console.log(require('./counted.js'));
${end}`;
      const { run } = fixture({
        '/project/measure.js': measure,
        '/project/counted.js':
          "module.exports = Object.keys(require('node:vm').runInThisContext('({ f: () => 1 })')).length;",
        '/project/plain.js':
          "const { runInThisContext } = require('node:vm'); console.log(`${runInThisContext('(() => 1)', { filename: 'x.js' })}`);",
      });
      for (const _ of [1, 2]) {
        const measured = await run('node measure.js');
        expect(measured.stdout, measured.stderr).toBe('null\nnull\n1\n');
        expect((await run('node plain.js')).stdout).toBe('() => 1\n');
      }
    },
  );

  it('a process.exit ends no other process of `xargs -P`, nor xargs', async () => {
    const { run } = fixture({
      '/project/busy.cjs':
        'const end = Date.now() + 60; while (Date.now() < end); console.log(process.argv[2]); process.exit(0);',
    });
    // The worker's own globals: what a process leaves pending, its end clears.
    const native = globalThis.setTimeout;
    globalThis.setTimeout = realmTimeout as never;
    try {
      expect(await run('echo a b c d | xargs -n1 -P3 node busy.cjs')).toMatchObject({
        exitCode: 0,
        stdout: 'a\nb\nc\nd\n',
      });
    } finally {
      globalThis.setTimeout = native;
    }
  });

  it('ends the loop at process.exit before a 0 ms timer queued ahead of the drain', async () => {
    const { fs, run } = fixture({ '/project/exit.cjs': `${NEXT_WRITE}\nprocess.exit(3);` });

    expect(await run('node exit.cjs')).toMatchObject({ status: 'exited', exitCode: 3 });
    await run('sleep 0.05');
    expect(fs.existsSync('/project/late.txt')).toBe(false);
  });

  it('ends the loop at a throwing uncaughtException listener with status 7', async () => {
    const { fs, run } = fixture({
      '/project/listener.cjs': `process.on('uncaughtException', () => { throw new Error('LISTENER'); });
${LATE_WRITE}
throw new Error('entry');`,
      '/project/ok.cjs': "console.log('next');",
    });

    const result = await run('node listener.cjs');
    expect(result).toMatchObject({ status: 'exited', exitCode: 7 });
    expect(result.stderr).toContain('Error: LISTENER');
    await run('sleep 0.05');
    expect(fs.existsSync('/project/late.txt')).toBe(false);
    expect(await run('node ok.cjs')).toMatchObject({ exitCode: 0, stdout: 'next\n' });
  });

  it.each([
    ['a 20 ms', LATE_WRITE],
    ['a 0 ms', NEXT_WRITE],
  ])('ends the loop at a no-listener entry throw with %s timer queued', async (_, write) => {
    const { fs, run } = fixture({
      '/project/fatal.cjs': `${write}\nthrow new Error('entry');`,
      '/project/ok.cjs': "console.log('next');",
    });

    // The next segment runs once the process is gone; its timer never does.
    const result = await run('node fatal.cjs ; echo next');
    expect(result).toMatchObject({ status: 'exited', exitCode: 0, stdout: 'next\n' });
    expect(result.requiresTermination).toBeUndefined();
    expect(result.stderr).toMatch(/^Error: entry\n {4}at \S+ \(\/project\/fatal\.cjs:\d+:7\)\n/u);
    await run('sleep 0.05');
    expect(fs.existsSync('/project/late.txt')).toBe(false);
    expect(await run('node ok.cjs')).toMatchObject({ exitCode: 0, stdout: 'next\n' });
  });

  it.each([
    ['an entry', 'node fatal.cjs'],
    [
      'an eval',
      `node -e "Promise.resolve().then(() => { process.exitCode = 5; }); throw new Error('entry')"`,
    ],
  ])('keeps the fatal status of %s throw from a microtask queued before it', async (_, line) => {
    const { run } = fixture({
      '/project/fatal.cjs':
        "Promise.resolve().then(() => { process.exitCode = 5; });\nthrow new Error('entry');",
    });

    expect(await run(line)).toMatchObject({ status: 'exited', exitCode: 1 });
  });

  it("keeps an 'exit' listener's exitCode over a microtask queued before the throw", async () => {
    const { run } = fixture({
      '/project/fatal.cjs': `process.on('exit', () => { process.exitCode = 9; });
Promise.resolve().then(() => { process.exitCode = 6; });
throw new Error('entry');`,
    });

    expect(await run('node fatal.cjs')).toMatchObject({ status: 'exited', exitCode: 9 });
  });

  it('takes the status a write from the report itself leaves, as Node reads it after printing', async () => {
    const { run } = fixture({
      '/project/fatal.cjs': `Promise.resolve().then(() => { process.exitCode = 6; });
const e = new Error('entry');
Object.defineProperty(e, 'stack', { get() { process.exitCode = 5; return 'Error: entry'; } });
throw e;`,
    });

    expect(await run('node fatal.cjs')).toMatchObject({ status: 'exited', exitCode: 5 });
  });

  it.each([
    ['silenced', '() => true'],
    ['throwing', "() => { throw new Error('write'); }"],
  ])('prints the fatal report to the invocation stderr past a %s guest write', async (_, write) => {
    const { run } = fixture({
      '/project/fatal.cjs': `process.stderr.write = ${write};\nthrow new Error('entry');`,
    });

    const result = await run('node fatal.cjs');
    expect(result).toMatchObject({ status: 'exited', exitCode: 1 });
    expect(result.stderr).toMatch(/^Error: entry\n {4}at /u);
  });

  it('ends a no-listener entry throw with the exitCode its exit listener sets', async () => {
    const { run } = fixture({
      '/project/fatal.cjs':
        "process.on('exit', () => { process.exitCode = 5; });\nthrow new Error('entry');",
    });

    expect(await run('node fatal.cjs')).toMatchObject({ status: 'exited', exitCode: 5 });
  });

  // Node v24.16.0: `L|exit 0 undefined`, `L|tick`, `L|job`, `L|await` (20/20); w.txt `job`; status 4.
  it("runs the work its 'exit' listeners queue before the command ends, as Node", async () => {
    const { fs, run } = fixture({
      '/project/late.cjs': `const fs = require('node:fs');
process.on('exit', (c) => console.log('L|exit', c, process.exitCode));
delete process._exiting;
process.on('exit', () => process.nextTick(() => console.log('L|tick')));
process.on('exit', () => Promise.resolve().then(() => { console.log('L|job'); fs.writeFileSync('/project/w.txt', 'job'); }));
process.on('exit', async () => { await null; console.log('L|await'); process.exitCode = 4; });`,
      '/project/ok.cjs': "console.log('next', process.exitCode);",
    });

    expect(await run('node late.cjs')).toMatchObject({
      status: 'exited',
      exitCode: 4,
      stdout: 'L|exit 0 undefined\nL|tick\nL|job\nL|await\n',
    });
    expect(new TextDecoder().decode(fs.readFileBytesSync('/project/w.txt'))).toBe('job');
    expect(await run('node ok.cjs')).toMatchObject({ exitCode: 0, stdout: 'next undefined\n' });
  });

  // The realm outlives its programs: a timer armed before a command is the realm's, not the
  // command's. The program works past its due time, so it comes due while the command's process
  // exits (after its 'exit' listener, or after a process.exit or fatal throw that ended the entry
  // and retired the command's timers); the command's own, armed in its 'exit' listener, never
  // runs (Node). Due 500 ms out: a slow start leaves the program's work before it (`before`).
  it.each([
    ['setTimeout', "'exit' listener"],
    ['setInterval', "'exit' listener"],
    ['setTimeout', 'process.exit in the entry'],
    ['setInterval', 'process.exit in the entry'],
    ['setTimeout', 'throw in the entry'],
    ['setInterval', 'throw in the entry'],
  ] as const)(
    "a realm %s armed before the command, due while the command exits from its %s, still runs; the command's own does not",
    async (method, ending) => {
      const key = Symbol.for('rifty.test.realm-timer');
      const work = `const realm = globalThis[Symbol.for('rifty.test.realm-timer')];
  realm.before = realm.fired();
  while (performance.now() < realm.due + 10);`;
      const { fs, run } = fixture({
        '/project/exit.cjs': `process.on('exit', () => {
  require('node:timers').setTimeout(() => require('node:fs').writeFileSync('/project/late.txt', 'late'), 0);
  ${ending === "'exit' listener" ? work : ''}
});
${ending === "'exit' listener" ? '' : `${work}\n${ending === 'throw in the entry' ? "throw new Error('entry failed');" : 'process.exit(0);'}`}`,
      });
      let fired = 0;
      const timer =
        method === 'setTimeout'
          ? realmTimeout(() => fired++, 500).unref()
          : setInterval(() => fired++, 500).unref();
      const realm = { due: performance.now() + 500, fired: () => fired, before: -1 };
      (globalThis as Record<symbol, unknown>)[key] = realm;
      try {
        expect(await run('node exit.cjs')).toMatchObject({
          status: 'exited',
          exitCode: ending === 'throw in the entry' ? 1 : 0,
        });
        await new Promise((resolve) => hostTimeout(resolve, method === 'setTimeout' ? 20 : 550));
        expect({
          before: realm.before,
          fired: method === 'setTimeout' ? fired : fired >= 2,
          late: fs.existsSync('/project/late.txt'),
        }).toEqual({
          before: 0,
          fired: method === 'setTimeout' ? 1 : true,
          late: false,
        });
      } finally {
        clearInterval(timer);
        delete (globalThis as Record<symbol, unknown>)[key];
      }
    },
  );

  // Node v24.16.0: a SIGINT while those jobs run reaches no listener (20/20: `L|exit`, `L|job`, 0).
  it("a Stop while the 'exit' listeners' jobs run reaches no SIGINT listener, as Node", async () => {
    const fs = new MemoryFsSync();
    fs.mkdirSync('/project', { recursive: true });
    fs.loadFixture({
      '/project/sig.cjs': `process.on('SIGINT', () => { console.log('L|sig'); require('node:fs').writeFileSync('/project/sig.txt', 'sig'); });
process.on('exit', () => console.log('L|exit'));
process.on('exit', async () => { await null; console.log('L|job'); });`,
    });
    setSyncMirror(fs);
    Object.defineProperty(globalThis, 'process', {
      configurable: true,
      writable: true, // As the realm's own: a same-realm child's turn puts its process there.
      value: riftyProcess,
    });
    const controller = new AbortController();
    const before = riftyProcess.rawListeners('SIGINT');
    let stdout = '';
    try {
      await runNoCoiProjectCommand(
        { project: { root: '/project' }, command: 'node sig.cjs', cwd: '/project', env: {} },
        controller.signal,
        {
          fs,
          flush: async () => 'memory',
          effects: () => 'unknown',
          onOutput(chunk, stream) {
            if (stream !== 'stdout') return;
            stdout += chunk;
            // Host task ahead of the exit's own: the Stop lands while the jobs are pending.
            if (chunk === 'L|exit\n') hostTimeout(() => controller.abort(), 0);
          },
        },
      );
      expect(controller.signal.aborted).toBe(true);
      expect(stdout).toBe('L|exit\nL|job\n');
      expect(fs.existsSync('/project/sig.txt')).toBe(false);
    } finally {
      riftyProcess.removeAllListeners('SIGINT');
      for (const listener of before) riftyProcess.on('SIGINT', listener as () => void);
    }
  });
});

describe('no-COI zlib termination faults', () => {
  it.each([
    ["z.gzip('hello', () => process.exit(0))", 0],
    ["z.gunzip('bad', () => process.exit(2))", 2],
    ["z.gzip('hello', () => console.log('late')); process.exit(3)", 3],
  ] as const)('settles and releases the worker on %s', async (code, exitCode) => {
    const { run } = fixture({
      '/project/stop.cjs': `const z = require('node:zlib'); ${code}`,
      '/project/next.cjs': "require('node:zlib').gzip('ok', () => console.log('next'));",
    });
    const stopped = await run('node stop.cjs');
    expect(stopped).toMatchObject({ status: 'exited', exitCode, stdout: '' });
    expect(stopped.requiresTermination).toBeUndefined();
    expect(await run('node next.cjs')).toMatchObject({ exitCode: 0, stdout: 'next\n' });
  });
});

describe('no-COI fs.watch across commands', () => {
  const native = { setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
  beforeAll(() => void Object.assign(globalThis, { setInterval, clearInterval }));
  afterAll(() => void Object.assign(globalThis, native));
  const WRITE = `require('node:timers').setTimeout(() => fs.appendFileSync('/project/f', 'x'), 10);`;
  it.each([
    // The catch keeps the exit signal from the test's host, whose timer it would escape.
    // The next poll comes due before the exit is cleaned up.
    [
      'exited in its listener',
      `fs.watch('/project/f', { interval: 2 }, () => {
        try { process.exit(3); } catch {}
        for (const end = Date.now() + 30; Date.now() < end; );
      });`,
      3,
    ],
    [
      'ended while it watched',
      "fs.watch('/project/f', { interval: 2, persistent: false }, () => {});",
      0,
    ],
  ])('hears a write after a command that %s', async (_name, watching, exitCode) => {
    const { run } = fixture({
      '/project/f': '0',
      '/project/first.cjs': `const fs = require('node:fs'); ${watching} ${WRITE}`,
      '/project/second.cjs': `
        const fs = require('node:fs');
        const watcher = fs.watch('/project/f', { interval: 2 }, () => { console.log('heard'); watcher.close(); });
        ${WRITE}
      `,
    });
    for (let round = 0; round < 4; round++) {
      expect(await run('node first.cjs')).toMatchObject({ status: 'exited', exitCode });
      expect(await run('node second.cjs')).toMatchObject({ exitCode: 0, stdout: 'heard\n' });
    }
  });
});

/** The requests of the realm's process not yet run or answered (`fs-io-submitted.ts`). */
const inFlight = (): number =>
  (Reflect.get(realmRecord, Symbol.for('rifty.runtime-js.fs-io-turn.in-flight.v1')) as Set<unknown>)
    .size;

// Node ends without waiting for these; here the realm goes on to its next program (Node's: another process).
describe('fs requests a program makes after its end joined the pool', () => {
  const LATE = `const fs = require('node:fs');
const late = () => { for (const f of ['late', 'next']) fs.writeFile(f, 'FROM A', () => console.log('late')); };
process.on('exit', async () => { for (let i = 0; i < 100; i++) await null; late(); });
`;
  const ends = {
    'its own end': { code: '', exitCode: 0 },
    'process.exit': { code: 'process.exit(3);', exitCode: 3 },
    'a fatal error': { code: "throw new Error('fatal');", exitCode: 1 },
    'a Stop': {
      code: "process.on('SIGINT', () => { try { process.exit(5); } catch {} }); setInterval(() => {}, 1000); console.log('up');",
      exitCode: 5, // its own, as Node
    },
  };
  for (const [name, { code, exitCode }] of Object.entries(ends))
    it(`are dropped: ${name}`, async () => {
      const { fs, run } = fixture({
        '/project/a.cjs': `process.chdir('/a');\n${LATE}${code}`,
        '/project/b.cjs':
          "process.chdir('/b'); require('node:fs').writeFileSync('next', 'B'); process.exit(0);",
      });
      for (const dir of ['/a', '/b']) fs.mkdirSync(dir, { recursive: true });
      const before = riftyProcess.rawListeners('SIGINT');
      try {
        const refs = activeRefs();
        const stop = name === 'a Stop' ? new AbortController() : undefined;
        const first = await run('node a.cjs', stop);
        expect(first).toMatchObject({ exitCode, stdout: stop ? 'up\n' : '' });
        expect([inFlight(), activeRefs() - refs]).toEqual([0, 0]);
        const landed = () => ['/a/late', '/a/next'].filter((path) => fs.existsSync(path));
        const left = landed();
        expect(await run('node b.cjs')).toMatchObject({ exitCode: 0, stdout: '' });
        expect([landed(), fs.existsSync('/b/late')]).toEqual([left, false]);
        expect(new TextDecoder().decode(fs.readFileBytesSync('/b/next'))).toBe('B');
      } finally {
        riftyProcess.removeAllListeners('SIGINT');
        for (const listener of before) riftyProcess.on('SIGINT', listener as () => void);
      }
    });

  // `runtime.eval` shares the realm: its request may be in flight when a bin or a command starts.
  it('are dropped, a request in flight before the program is not', async () => {
    const { fs } = fixture({});
    const write = (path: string) =>
      new Promise<string>((done) => writeFile(path, 'x', () => done(path)));
    const start = [inFlight(), activeRefs()];
    const outer = write('/project/outer');
    const scope = openNoCoiInvocationScope();
    const heard: string[] = [];
    void write('/project/own').then((path) => heard.push(path));
    scope.end();
    expect(inFlight()).toBe((start[0] ?? 0) + 1);
    expect(await outer).toBe('/project/outer');
    await new Promise((done) => hostTimeout(done, 20));
    expect([fs.existsSync('/project/outer'), fs.existsSync('/project/own'), heard]).toEqual([
      true,
      false,
      [],
    ]);
    expect([inFlight(), activeRefs()]).toEqual(start);
  });
});
