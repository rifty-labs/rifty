/**
 * `timeout` against GNU coreutils 9.7: the recorded status, stdout and stderr of every line
 * (`fixtures/timeout/linux.json`, `capture.mjs`), and what it does to a program, which a host
 * registers and which hears signals through `ctx.foreground`.
 */
import { readFileSync } from 'node:fs';
import type { SignalName } from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ForegroundSignals,
  Shell,
  type ShellCommand,
  type StdinReader,
} from '../src/index.ts';

type Row = readonly [line: string, status: number, stdout: string, stderr: string];
const { rows } = JSON.parse(
  readFileSync(new URL('../fixtures/timeout/linux.json', import.meta.url), 'utf8'),
) as { readonly rows: readonly Row[] };

const PATH = '/usr/bin:/bin';
const shell = (): Shell => {
  const fileSystem = new MemoryFsSync();
  return new Shell({ env: { PATH }, fileSystem, execBin: async () => 0, execSh: async () => 0 });
};

describe('timeout against the recorded GNU rows', () => {
  it.concurrent.each(rows)('%s', async (line, status, stdout, stderr) => {
    const got = await shell().run(line);
    expect([got.exitCode, got.stdout, got.stderr]).toEqual([status, stdout, stderr]);
  });
});

it.each([
  ['timeout -s STOP 1 true', 'shell.timeout.-s STOP'],
  ['timeout -s RTMIN+1 1 true', 'shell.timeout.-s RTMIN+1'],
  ['timeout -s RTMAX-30 1 true', 'shell.timeout.-s RTMAX-30'],
  ['timeout -s 40 1 true', 'shell.timeout.-s 40'],
  ['timeout --help', 'shell.timeout.--help'],
])('%s is refused by name', async (line, feature) => {
  const got = await shell().run(line);
  expect(got.exitCode).toBe(1);
  expect(got.stderr).toContain(`Not implemented: ${feature}`);
});

it('takes no letter whose upper case alone is one of a signal', async () => {
  expect(await shell().run('timeout -s s\u0131gint 5 true')).toMatchObject({ exitCode: 125 });
});

describe('a program under timeout', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** A program that hears `heard` (GNU's SIGCONT comes after a signal) and ends as `answer` says. */
  function host(answer: (signal: string, end: (status: number) => void) => void) {
    const sh = shell();
    const heard: string[] = [];
    const program: ShellCommand = (_args, ctx) =>
      new Promise((resolve) => {
        const leave = ctx.foreground?.join((signal) => {
          heard.push(signal);
          if (signal === 'SIGCONT') return;
          answer(signal, (status) => {
            leave?.(status > 128 ? signal : null);
            resolve({ code: status, signal: null });
          });
        });
      });
    sh.registerCommand('node', program);
    return { sh, heard };
  }
  const dies = (signal: string, end: (status: number) => void): void =>
    end(signal === 'SIGKILL' ? 137 : 143);

  it.each([
    ['timeout 5 node server.js', 124],
    ['timeout -p 5 node server.js', 3],
  ])('gets the signal and ends by its own listener: %s', async (line, status) => {
    const { sh, heard } = host((_signal, end) => setTimeout(() => end(3), 700));
    let done = false;
    const run = sh.run(line).finally(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(heard).toEqual([]);
    await vi.advanceTimersByTimeAsync(700);
    expect(heard).toEqual(['SIGTERM', 'SIGCONT']);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await run).exitCode).toBe(status);
  });

  it('deaf to the signal gets SIGKILL after -k', async () => {
    const deaf = (signal: string, end: (status: number) => void): void => {
      if (signal === 'SIGKILL') end(137);
    };
    const { sh, heard } = host(deaf);
    const run = sh.run('timeout -s INT -k 2 5 node server.js');
    await vi.advanceTimersByTimeAsync(6_999);
    expect(heard).toEqual(['SIGINT', 'SIGCONT']);
    await vi.advanceTimersByTimeAsync(1);
    expect(heard).toEqual(['SIGINT', 'SIGCONT', 'SIGKILL']);
    expect((await run).exitCode).toBe(137);
  });

  // GNU 9.7 with Node 24.16.0: the program's status is that of `env`, `exec` and `timeout`, not of sh.
  it.each([
    ['env A=1 node server.js', 3],
    ["sh -c 'exec node server.js'", 3],
    ['timeout 9 node server.js', 3],
    ["sh -c 'node server.js; echo after'", 143],
    ['xargs node server.js </dev/null', 143],
  ])('-p has the status of the command: %s', async (line, status) => {
    const { sh, heard } = host((_signal, end) => setTimeout(() => end(3), 100));
    const run = sh.run(`timeout -p 5 ${line}`);
    await vi.runAllTimersAsync();
    expect(await run).toMatchObject({ exitCode: status, stdout: '' });
    expect(heard).toEqual(['SIGTERM', 'SIGCONT']);
  });

  // GNU 9.7: the earlier of its two times holds.
  it.each([
    ['-p 5 timeout -k 2 0', 'SIGTERM', 7],
    ['5 timeout -k 2 9', 'SIGTERM', 7],
    ['-s HUP 5 timeout -k 2 9', 'SIGHUP', 7],
    ['3 timeout -k 30 6', 'SIGTERM', 6],
    ['6 timeout -k 5 3', 'SIGTERM', 8],
  ])('a signal to timeout itself sets its -k going: timeout %s', async (options, first, over) => {
    const { sh, heard } = host((signal, end) => {
      if (signal === 'SIGKILL') end(137);
    });
    const run = sh.run(`timeout ${options} node server.js`);
    await vi.advanceTimersByTimeAsync(over * 1_000 - 1);
    expect([heard[0], heard.includes('SIGKILL')]).toEqual([first, false]);
    await vi.advanceTimersByTimeAsync(1);
    expect(heard.at(-1)).toBe('SIGKILL');
    expect((await run).exitCode).toBe(137);
    expect(vi.getTimerCount()).toBe(0);
  });

  // GNU 9.7 with Node 24.16.0. `sent`: what `timeout` itself gets, a second apart, from 1 s on.
  const REPEATS: readonly [string, readonly SignalName[], readonly string[], number][] = [
    ['timeout 9 node a.js', ['SIGTERM', 'SIGTERM'], ['SIGTERM'], 3],
    ['timeout -s USR2 9 node a.js', ['SIGUSR2', 'SIGUSR2'], ['SIGUSR2'], 3],
    ['timeout -s WINCH 9 node a.js', ['SIGWINCH'], ['SIGWINCH'], 3],
    ['timeout 9 node a.js', ['SIGWINCH', 'SIGCONT'], ['SIGTERM'], 124],
    // Its own at the end of the time comes all the same.
    ['timeout 3 node a.js', ['SIGTERM', 'SIGTERM'], ['SIGTERM', 'SIGTERM'], 124],
    ['timeout 3 node a.js', ['SIGALRM'], ['SIGTERM', 'SIGTERM'], 124],
    // The terminal gives a key to the whole group: each press is the program's.
    ['timeout 9 node a.js', ['SIGINT', 'SIGINT'], ['SIGINT', 'SIGINT'], 3],
    ['timeout 9 node a.js', ['SIGQUIT', 'SIGQUIT'], ['SIGQUIT', 'SIGQUIT'], 3],
  ];
  it.each(REPEATS)('passes a signal on once, a key each time: %s gets %j', async (...row) => {
    const [line, sent, hears, status] = row;
    const { sh, heard } = host((_signal, end) => {
      if (heard.length === 1) setTimeout(() => end(3), 6_000);
    });
    const joined = new Set<(signal: SignalName) => void>();
    const foreground: ForegroundSignals = {
      ending: 'SIGTERM',
      join: (deliver) => {
        joined.add(deliver);
        return () => joined.delete(deliver);
      },
    };
    const run = sh.run(line, { foreground });
    for (const signal of sent) {
      await vi.advanceTimersByTimeAsync(1_000);
      for (const deliver of joined) deliver(signal);
    }
    await vi.runAllTimersAsync();
    expect((await run).exitCode).toBe(status);
    expect(heard.filter((signal) => signal !== 'SIGCONT')).toEqual(hears);
  });

  // GNU 9.7: a server whose second SIGTERM is "leave now" hears one, of the two times.
  it.each([
    ['timeout 5 timeout -k 5 4 node server.js', ['SIGTERM', 'SIGCONT', 'SIGKILL'], 9, 137],
    ['timeout 5 timeout 4 node server.js', ['SIGTERM', 'SIGCONT'], 14, 124],
  ])('two times, one SIGTERM: %s', async (line, all, over, status) => {
    let terms = 0;
    const { sh, heard } = host((signal, end) => {
      if (signal === 'SIGKILL') end(137);
      else if (++terms === 2) end(7);
      else setTimeout(() => end(3), 10_000);
    });
    let done = false;
    const run = sh.run(line).finally(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(over * 1_000 - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await run).exitCode).toBe(status);
    expect(heard).toEqual(all);
  });

  // GNU 9.7: seconds until SIGKILL. SIGALRM is the end of its time, and puts no alarm off.
  it.each([
    ['-s ALRM 3 timeout -k 1 5', 'SIGTERM', 4],
    ['-s ALRM 3 timeout -k 4 5', 'SIGTERM', 5],
    ['-s ALRM 1 timeout -s HUP -k 4 3', 'SIGHUP', 3],
    ['-s WINCH 3 timeout -s WINCH -k 1 9', 'SIGWINCH', 4],
    ['-s CONT 3 timeout -s CONT -k 1 9', 'SIGCONT', 4],
  ])('its own signal and SIGALRM set its -k going: timeout %s', async (options, first, over) => {
    const { sh, heard } = host((signal, end) => {
      if (signal === 'SIGKILL') end(137);
    });
    const run = sh.run(`timeout ${options} node server.js`);
    await vi.advanceTimersByTimeAsync(over * 1_000 - 1);
    expect([heard[0], heard.includes('SIGKILL')]).toEqual([first, false]);
    await vi.advanceTimersByTimeAsync(1);
    expect(heard.at(-1)).toBe('SIGKILL');
    expect((await run).exitCode).toBe(137);
  });

  // GNU's inner `timeout` dies of it, and the program lives on without it.
  it.each([
    ['timeout -s USR1 1 timeout -k 1 9 node server.js', 1],
    ['timeout -s PIPE -k 5 1 timeout -s USR1 9 node server.js', 1],
    ['timeout -s IO 1 timeout 9 sleep 60', 1],
    ["timeout -s USR1 1 sh -c 'timeout 9 node server.js; echo after'", 124],
  ])('a signal that ends an inner timeout is refused by name: %s', async (line, status) => {
    const { sh, heard } = host((signal, end) => {
      if (signal === 'SIGKILL') setTimeout(() => end(137), 100);
    });
    let joined = 0;
    const foreground: ForegroundSignals = {
      ending: 'SIGTERM',
      join: () => {
        joined++;
        return () => joined--;
      },
    };
    const run = sh.run(line, { foreground });
    await vi.advanceTimersByTimeAsync(1_100);
    expect(await run).toMatchObject({
      exitCode: status,
      stdout: '',
      stderr: expect.stringMatching(
        /^timeout: Not implemented: shell\.timeout\.nested-signal .*\n$/u,
      ),
    });
    expect(heard).toEqual(line.includes('node') ? ['SIGKILL'] : []);
    expect([joined, vi.getTimerCount()]).toEqual([0, 0]);
  });

  it('a key pressed again and again does not put -k off', async () => {
    const joined = new Set<(signal: 'SIGINT') => void>();
    const foreground: ForegroundSignals = {
      ending: 'SIGTERM',
      join: (deliver) => {
        joined.add(deliver);
        return () => joined.delete(deliver);
      },
    };
    const { sh, heard } = host((signal, end) => {
      if (signal === 'SIGKILL') end(137);
    });
    const run = sh.run('timeout -k 2 20 node server.js', { foreground });
    for (let second = 0; second < 2; second++) {
      await vi.advanceTimersByTimeAsync(1_000);
      for (const deliver of joined) deliver('SIGINT');
    }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(heard.filter((signal) => signal !== 'SIGCONT')).toEqual(['SIGINT', 'SIGINT', 'SIGKILL']);
    expect((await run).exitCode).toBe(137);
  });

  it('a signal that ends nothing leaves an inner timeout as it was', async () => {
    const { sh, heard } = host((signal, end) => {
      if (signal === 'SIGKILL') end(137);
    });
    const run = sh.run('timeout -s WINCH 1 timeout -k 1 5 node server.js');
    await vi.advanceTimersByTimeAsync(4_999);
    expect(heard).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(heard).toEqual(['SIGTERM', 'SIGCONT', 'SIGKILL']);
    expect((await run).exitCode).toBe(137);
  });

  it('ends a host command between two of its programs', async () => {
    const sh = shell();
    sh.registerCommand('npm', async (_args, ctx) => {
      ctx.foreground?.join(() => {})(null);
      await new Promise((resolve) => ctx.signal?.addEventListener('abort', resolve));
      return 130;
    });
    const run = sh.run('timeout -s KILL 5 npm run a; echo $?; timeout -p 5 npm run a');
    await vi.runAllTimersAsync();
    expect(await run).toMatchObject({ exitCode: 143, stdout: '137\n' });
  });

  it.each([
    ['CONT', ['SIGCONT']],
    ['KILL', ['SIGKILL']],
  ])('no SIGCONT comes after -s %s', async (signal, all) => {
    const { sh, heard } = host((_signal, end) => setTimeout(() => end(137), 100));
    const run = sh.run(`timeout -s ${signal} 5 node server.js`);
    await vi.advanceTimersByTimeAsync(5_050);
    expect(heard).toEqual(all);
    await vi.advanceTimersByTimeAsync(60);
    if (signal === 'KILL') expect((await run).exitCode).toBe(137);
  });

  it.each(['true', 'nosuch', 'refused', 'node'])(
    'leaves nothing behind: timeout 5 %s',
    async (name) => {
      const sh = new Shell({
        env: { PATH },
        fileSystem: new MemoryFsSync(),
        assertCommand: (command) => {
          if (command === 'refused') throw new Error('refused');
        },
      });
      sh.registerCommand('node', async () => {
        throw new Error('no such worker');
      });
      let joined = 0;
      const foreground: ForegroundSignals = {
        ending: 'SIGTERM',
        join: () => {
          joined++;
          return () => joined--;
        },
      };
      /** Listeners of any signal a line leaves. */
      const listeners = async (line: string): Promise<number> => {
        const add = vi.spyOn(EventTarget.prototype, 'addEventListener');
        const remove = vi.spyOn(EventTarget.prototype, 'removeEventListener');
        const { signal } = new AbortController();
        await sh.run(line, { foreground, signal }).catch(() => {});
        const left = add.mock.calls.length - remove.mock.calls.length;
        vi.restoreAllMocks();
        return left;
      };
      const plain = await listeners('true');
      expect(await listeners(`timeout -k 1 5 ${name}`)).toBe(plain);
      expect([joined, vi.getTimerCount()]).toEqual([0, 0]);
    },
  );

  it('Stop sets -k going for a program, and nothing for a command of the shell', async () => {
    const { sh, heard } = host((signal, end) => {
      if (signal === 'SIGKILL') end(137);
    });
    const stop = new AbortController();
    const awaitAbortSettlement = true;
    const run = sh.run('timeout -k 2 9 node server.js', {
      signal: stop.signal,
      awaitAbortSettlement,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    stop.abort();
    await vi.advanceTimersByTimeAsync(2_000);
    await run;
    expect(heard).toEqual(['SIGKILL']);

    const deaf = new AbortController();
    const written: string[] = [];
    const line = shell().run('timeout -v -k 1 2 wc -l', {
      stdin: { read: () => new Promise(() => {}) },
      signal: deaf.signal,
      onChunk: (chunk) => written.push(chunk),
    });
    await vi.advanceTimersByTimeAsync(1_000);
    deaf.abort();
    await vi.advanceTimersByTimeAsync(9_000);
    expect((await line).exitCode).toBe(130);
    expect([written, vi.getTimerCount()]).toEqual([[], 0]);
  });

  it('ends a line of sh whose program is over already', async () => {
    const sh = shell();
    sh.registerCommand('node', async (_args, ctx) => {
      ctx.foreground?.join(() => {})(null);
      return 0;
    });
    const run = sh.run("timeout -p 5 sh -c 'node a.js; sleep 9; echo after'");
    await vi.runAllTimersAsync();
    expect(await run).toMatchObject({ exitCode: 143, stdout: '' });
  });

  it('a program under a command of the shell can ask what its input holds', async () => {
    const sh = shell();
    sh.registerCommand('node', async (_args, ctx) => {
      ctx.stdout.write(String(await ctx.stdin?.ready?.()));
      return 0;
    });
    const run = sh.run('echo a > f; timeout 5 env A=1 node < f');
    await vi.runAllTimersAsync();
    expect((await run).stdout).toBe('file');
  });

  it('its command is under the policy of the host', async () => {
    const asked: string[] = [];
    const sh = new Shell({
      env: { PATH },
      fileSystem: new MemoryFsSync(),
      assertCommand: (name, args) => void asked.push([name, ...args].join(' ')),
    });
    const run = sh.run('timeout 5 echo a');
    await vi.runAllTimersAsync();
    await run;
    expect(asked).toEqual(['timeout 5 echo a', 'echo a']);
  });

  it('a signal that ends nothing leaves the line of sh', async () => {
    const { sh, heard } = host((_signal, end) => setTimeout(() => end(7), 100));
    const run = sh.run("timeout -p -s WINCH -k 0 5 sh -c 'node server.js; echo after'");
    await vi.runAllTimersAsync();
    expect(await run).toMatchObject({ exitCode: 0, stdout: 'after\n' });
    expect(heard).toEqual(['SIGWINCH', 'SIGCONT']);
  });

  it('in a line of sh ends that line', async () => {
    const { sh, heard } = host(dies);
    const run = sh.run("timeout 5 sh -c 'node a.js; echo after; node b.js'");
    await vi.runAllTimersAsync();
    expect(await run).toMatchObject({ exitCode: 124, stdout: '' });
    expect(heard).toEqual(['SIGTERM']);
  });

  it('a host command stopped by its abort signal is ended, one that fails says so', async () => {
    const sh = shell();
    sh.registerCommand('npm', async (_args, ctx) => {
      await new Promise((resolve) => ctx.signal?.addEventListener('abort', resolve));
      throw ctx.signal?.reason;
    });
    sh.registerCommand('node', async () => {
      throw new Error('no such worker');
    });
    const run = sh.run('timeout 5 npm run dev; echo "st $?"; timeout -p 5 npm ci');
    await vi.runAllTimersAsync();
    expect(await run).toMatchObject({ exitCode: 143, stdout: 'st 124\n', stderr: '' });
    expect(await sh.run('timeout 5 node a.js')).toMatchObject({
      exitCode: 1,
      stderr: 'timeout: no such worker\n',
    });
  });

  it('is still in the terminal, which learns only of a death by its own key', async () => {
    const joined = new Set<(signal: 'SIGINT') => void>();
    const deaths: (string | null)[] = [];
    const foreground: ForegroundSignals = {
      ending: 'SIGTERM',
      join: (deliver) => {
        joined.add(deliver);
        return (diedOf) => {
          deaths.push(diedOf);
          joined.delete(deliver);
        };
      },
    };
    const typed = host(dies);
    const run = typed.sh.run('timeout 5 node server.js', { foreground });
    await vi.advanceTimersByTimeAsync(1_000);
    for (const deliver of joined) deliver('SIGINT');
    expect((await run).exitCode).toBe(143);
    expect([typed.heard, deaths, joined.size]).toEqual([['SIGINT'], ['SIGINT'], 0]);
    expect(vi.getTimerCount()).toBe(0);

    const late = host(dies);
    const timed = late.sh.run('timeout -s INT 5 node server.js', { foreground });
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await timed).exitCode).toBe(124);
    expect([late.heard, deaths]).toEqual([['SIGINT'], ['SIGINT', null]]);
  });

  it('a command of the shell leaves the terminal input to the next one', async () => {
    const typed: string[] = [];
    const waiting = new Set<() => void>();
    const stdin: StdinReader = {
      read: async (signal) => {
        while (!signal?.aborted && typed.length === 0)
          await new Promise<void>((wake) => {
            waiting.add(wake);
            signal?.addEventListener('abort', () => wake(), { once: true });
          });
        const line = signal?.aborted ? undefined : typed.shift();
        return line === undefined || line === '^D' ? null : new TextEncoder().encode(line);
      },
    };
    const run = shell().run('timeout 1 cat; echo "st $?"; cat', { stdin });
    await vi.advanceTimersByTimeAsync(1_000);
    typed.push('typed', '^D');
    for (const wake of waiting) wake();
    expect((await run).stdout).toBe('st 124\ntyped');
  });

  it('a command of the shell that goes on is over for the line, and mute', async () => {
    let end = (_: null): void => {};
    const input = new Promise<null>((resolve) => {
      end = resolve;
    });
    const written: string[] = [];
    // A `wc` whose input ends late, whoever asks it to stop.
    const run = shell().run('timeout 1 wc -l; echo next', {
      stdin: { read: () => input },
      onChunk: (chunk) => written.push(chunk),
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await run).stdout).toBe('next\n');
    end(null);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(written).toEqual(['next\n']);
  });

  it.each([1, 60])('needs no AbortSignal.any, `timeout %i cat`', async (seconds) => {
    // Chromium has it from 116, the browser floor is older.
    vi.spyOn(AbortSignal, 'any').mockImplementation(() => {
      throw new TypeError('AbortSignal.any is not a function');
    });
    const interrupt = new AbortController();
    const stdin: StdinReader = {
      read: (signal) =>
        new Promise((resolve) => {
          signal?.addEventListener('abort', () => resolve(null), { once: true });
        }),
    };
    const run = shell().run(`timeout ${seconds} cat`, { stdin, signal: interrupt.signal });
    await vi.advanceTimersByTimeAsync(1_000);
    interrupt.abort();
    expect((await run).exitCode).toBe(seconds === 1 ? 124 : 130);
  });

  it('is its child, in a job of its own too, and ends in time there', async () => {
    const sh = shell();
    const seen: unknown[] = [];
    sh.registerCommand('node', async ([seconds], ctx) => {
      seen.push(ctx.process);
      await new Promise<void>((end) => {
        const leave = ctx.foreground?.join(() => {
          leave?.('SIGTERM');
          end();
        });
        if (seconds) setTimeout(end, Number(seconds) * 1_000);
      });
      return 0;
    });
    const run = sh.run(
      'timeout 5 node & wait $!; echo "$? $!"; env node 1 & wait $!; echo "$? $!"',
    );
    await vi.runAllTimersAsync();
    expect((await run).stdout).toBe('124 2\n0 3\n');
    expect(seen).toEqual([
      { pid: 2, replace: false },
      { pid: 3, replace: true },
    ]);
  });

  it('is left alone past what one timer can hold', async () => {
    const { sh, heard } = host(dies);
    const run = sh.run('timeout 30d node server.js');
    await vi.advanceTimersByTimeAsync(30 * 86_400_000 - 1);
    expect(heard).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect((await run).exitCode).toBe(124);
  });
});
