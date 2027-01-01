/**
 * `xargs` against GNU findutils 4.10: every line's recorded status, stdout and stderr
 * (`fixtures/xargs/linux.json`, `capture.mjs`), and what a recording cannot hold.
 */
import { readFileSync } from 'node:fs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { Shell, type ShellOptions } from '../src/index.ts';

type Row = readonly [string, readonly string[], number, string, string];
const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/xargs/linux.json', import.meta.url), 'utf8'),
) as { readonly files: Readonly<Record<string, string>>; readonly rows: readonly Row[] };

const enc = new TextEncoder();
const given = (...chunks: string[]) => ({
  read: async () => (chunks.length > 0 ? enc.encode(chunks.shift()!) : null),
});

function shell(options: ShellOptions = {}) {
  const fileSystem = new MemoryFsSync();
  fileSystem.mkdirSync('/w/d', { recursive: true });
  for (const [name, text] of Object.entries(fixture.files))
    fileSystem.writeFileSync(`/w/${name}`, enc.encode(text));
  const env = { PATH: '/usr/bin:/bin' };
  const sh = new Shell({ cwd: '/w', env, fileSystem, execBin: async () => 0, ...options });
  sh.registerCommand('exits', async ([status]) => Number(status));
  return sh;
}

const quoted = (args: readonly string[]) =>
  args.map((word) => ` '${word.replaceAll("'", "'\\''")}'`).join('');

/** In chunks of any size. */
it.each([1, 7, 1 << 16])('as GNU xargs, every recorded line, read by %i', async (length) => {
  const differ: unknown[] = [];
  for (const [input, args, ...theirs] of fixture.rows) {
    const bytes = enc.encode(input);
    let at = 0;
    const stdin = {
      read: async () => {
        const chunk = bytes.subarray(at, at + length);
        at += length;
        return chunk.length > 0 ? chunk : null;
      },
    };
    const run = await shell().run(`xargs${quoted(args)}`, { stdin });
    const own = [run.exitCode, run.stdout, run.stderr];
    if (JSON.stringify(own) !== JSON.stringify(theirs)) differ.push({ input, args, own, theirs });
  }
  expect(differ).toEqual([]);
});

// Live: `seq 100000 | xargs echo | wc -lc`, `env -i xargs -s 9999999 true`.
it('a command line has at most 128 KiB, and what the environment leaves of 2 MiB', async () => {
  const input = Array.from({ length: 100_000 }, (_, i) => `${i + 1}\n`).join('');
  const run = await shell().run('xargs echo | wc -lc', { stdin: given(input) });
  expect(run.stdout.trim().split(/ +/u)).toEqual(['5', '588895']);
  for (const [length, status] of [
    [131_066, 0],
    [131_067, 1],
  ] as const) {
    const one = await shell().run('xargs echo', { stdin: given('x'.repeat(length)) });
    expect(one.exitCode).toBe(status);
  }
  const wide = await shell({ env: { A: '1' } }).run('xargs -s 9999999 true', { stdin: given() });
  expect(wide.stderr).toBe('xargs: value 9999999 for -s option should be <= 2095093\n');
});

/** `slow NAME` ends when told; `log`: what started and ended. */
function slow() {
  const sh = shell();
  const log: string[] = [];
  const ends = new Map<string, (status: number) => void>();
  sh.registerCommand('slow', ([name]) => {
    log.push(`+${name}`);
    return new Promise((resolve) => {
      ends.set(name!, (status) => {
        log.push(`-${name}`);
        resolve(status);
      });
    });
  });
  /** Until xargs waits for a command or for input: before each start it may yield with a timer. */
  const settle = async () => {
    for (let seen = -1; seen < log.length; ) {
      seen = log.length;
      await new Promise((resolve) => setImmediate(resolve));
      // Set after the timer of xargs, so it fires after it.
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  const end = async (name: string, status = 0) => {
    ends.get(name)!(status);
    await settle();
  };
  return { sh, log, end, settle };
}

it('runs one at a time, `-P N` at most N, `-P 0` all', async () => {
  for (const [options, first, second] of [
    ['', '+a', '+a -a +b'],
    ['-P 2', '+a +b', '+a +b -a +c'],
    ['-P 0', '+a +b +c', '+a +b +c -a'],
  ] as const) {
    const { sh, log, end, settle } = slow();
    const run = sh.run(`xargs -n1 ${options} slow`, { stdin: given('a b c') });
    await settle();
    expect(log.join(' ')).toBe(first);
    await end('a', 3);
    expect(log.join(' ')).toBe(second);
    await end('b');
    await end('c');
    expect((await run).exitCode).toBe(123);
  }
});

it('255 starts nothing more and waits for what runs', async () => {
  const { sh, log, end, settle } = slow();
  const run = sh.run('xargs -n1 -P 2 slow', { stdin: given('a b c d') });
  await settle();
  await end('b', 255);
  await end('a');
  expect(await run).toMatchObject({
    exitCode: 124,
    stderr: 'xargs: slow: exited with status 255; aborting\n',
  });
  expect(log.join(' ')).toBe('+a +b -b -a');
});

// Live: `{ printf '%s\\n' 'sleep .3; exit 3' 'sleep .1; exit 255'; sleep .6; echo 'echo more'; } |
// xargs -P3 -n1 -d '\\n' sh -c`, and so each row, whichever ends first: what has ended it reaps right before
// it starts the next, by the order they started in.
it('what ends while it yields to the event loop has ended before the next starts', async () => {
  const killed = { code: null, signal: 'SIGKILL' } as const;
  const said255 = 'xargs: job: exited with status 255; aborting\n';
  const said9 = 'xargs: job: terminated by signal 9\n';
  for (const [procs, ends, status, stderr] of [
    [1, [255], 124, said255],
    [2, [255], 124, said255],
    [0, [255], 124, said255],
    [3, [3, 255], 124, said255],
    [0, [3, 255], 124, said255],
    [3, [255, 3], 123, said255],
    [3, [killed, 255], 124, said9 + said255],
    [3, [255, killed], 125, said255 + said9],
  ] as const) {
    const sh = shell();
    let running = 0;
    let late = 0;
    const resolves: (() => void)[] = [];
    sh.registerCommand('job', ([name]) => {
      if (name === 'more') {
        if (running === 0) late++;
        return Promise.resolve(0);
      }
      running++;
      return new Promise((resolve) => {
        resolves.push(() => {
          running--;
          resolve(ends[Number(name)]!);
        });
        // The last to start ends first. Input and `more` take no turn of the event loop: these
        // timers fire in the yield of xargs.
        if (running === ends.length) for (const end of resolves.reverse()) setTimeout(end);
      });
    });
    const chunks = ends.map((_, i) => `${i} `);
    const read = async () => enc.encode(chunks.shift() ?? 'more ');
    const run = await sh.run(`xargs -n1 -P ${procs} job`, { stdin: { read } });
    expect([procs, ends, run.exitCode, run.stderr, late]).toEqual([procs, ends, status, stderr, 0]);
  }
});

// Live: `printf "1 bad'x" | xargs -n1 false`; `… 'exit 255' 'sleep 1; exit 3' | xargs -P2 -d '\\n' -n1 sh -c`,
// with a line more, and with that line only after both ended.
it('of several failures its status is the highest, or of those after the one that stopped it', async () => {
  const quote = await shell().run('xargs -n1 false', { stdin: given("1 bad'x") });
  expect(quote.stderr).toContain('unmatched single quote');
  expect(quote.exitCode).toBe(123);
  for (const [statuses, more, status] of [
    [[255, 3], '', 124],
    [[3, 255], '', 124],
    [[255, 3], " 'c", 124],
    [[255, 3], ' last', 123],
    [[255, 0], ' last', 124],
    [[255, 255, 3], ' last', 124],
  ] as const) {
    for (const late of [false, true]) {
      const { sh, log, end, settle } = slow();
      const items = statuses.map((_, i) => `${i}`);
      let ended = (): void => {};
      const all = new Promise<void>((resolve) => {
        ended = resolve;
      });
      const chunks = late ? [`${items.join(' ')} `, more] : [items.join(' ') + more];
      const stdin = {
        read: async () => {
          if (late && chunks.length === 1) await all;
          return chunks.length > 0 ? enc.encode(chunks.shift()!) : null;
        },
      };
      const run = sh.run(`xargs -n1 -P ${items.length} slow`, { stdin });
      await settle();
      for (const [i, one] of statuses.entries()) await end(`${i}`, one);
      ended();
      expect([(await run).exitCode, late, statuses, more]).toEqual([status, late, statuses, more]);
      expect(log).not.toContain('+last');
    }
  }
});

// Live: `{ printf '%s\\n' 'sleep .3; exit 3' 'sleep .1; exit 255'; sleep .7; echo 'echo last'; } |
// xargs -P2 -n1 -d '\\n' sh -c`.
it('those that ended while it read count by the order they started in', async () => {
  const { sh, end, settle } = slow();
  let ended = (): void => {};
  const all = new Promise<void>((resolve) => {
    ended = resolve;
  });
  const chunks = ['a b ', 'last'];
  const read = async () => {
    if (chunks.length === 1) await all;
    return chunks.length > 0 ? enc.encode(chunks.shift()!) : null;
  };
  const run = sh.run('xargs -n1 -P2 slow', { stdin: { read } });
  await settle();
  await end('b', 255);
  await end('a', 3);
  ended();
  // By the order of their ends 123: `a` after `b`.
  expect((await run).exitCode).toBe(124);
});

// Live: `{ echo 3; sleep 1; echo x; } | xargs -n1 -P2 ./job`, `job` removed meanwhile.
it('a command that cannot start is its status only when no other failed', async () => {
  for (const [status, whole] of [
    [0, 127],
    [3, 123],
    [255, 124],
  ] as const) {
    const fileSystem = new MemoryFsSync();
    fileSystem.mkdirSync('/w', {});
    fileSystem.writeFileSync('/w/job', enc.encode('#!/usr/bin/env node\n'));
    fileSystem.chmodSync('/w/job', 0o755);
    let end = (): void => {};
    const execBin = () =>
      new Promise<number>((resolve) => {
        end = () => resolve(status);
      });
    const chunks = ['a ', 'b'];
    const read = async () => {
      if (chunks.length === 1) fileSystem.rmSync('/w/job', {});
      if (chunks.length === 0) end();
      return chunks.length > 0 ? enc.encode(chunks.shift()!) : null;
    };
    const run = shell({ fileSystem, execBin }).run('xargs -n1 -P2 ./job', { stdin: { read } });
    await new Promise((resolve) => setTimeout(resolve, 5));
    end();
    const { exitCode, stderr } = await run;
    expect([exitCode, stderr]).toEqual([
      whole,
      `xargs: ./job: No such file or directory\n${status === 255 ? 'xargs: ./job: exited with status 255; aborting\n' : ''}`,
    ]);
  }
});

it('starts nothing more once a command threw', async () => {
  const thrown = new Error('broken');
  for (const broken of [
    () => {
      throw thrown;
    },
    () => Promise.reject(thrown),
    async () => {
      throw thrown;
    },
  ])
    for (const options of ['-P2 -I% job %', '-P2 -n1 job', '-P0 -n1 job']) {
      const sh = shell();
      const log: unknown[] = [];
      sh.registerCommand('job', ([name]) => {
        log.push(name);
        return broken();
      });
      const run = await sh.run(`xargs ${options}`, { stdin: given('a\nb\n') });
      expect([options, run.exitCode, run.stderr, log]).toEqual([
        options,
        1,
        'xargs: broken\n',
        ['a'],
      ]);
    }
});

it("what runs reads nothing, with `-a FILE` xargs' own input", async () => {
  const own = await shell().run('echo - > dash; xargs -a dash cat', { stdin: given('own\n') });
  expect(own.stdout).toBe('own\n');
  for (const options of ['-L1', '-a - -L1']) {
    const none = await shell().run(`xargs ${options} cat`, { stdin: given('-\n', 'in\n') });
    expect(none).toMatchObject({ exitCode: 0, stdout: '1 2\n', stderr: '' });
  }
});

// Live: `echo 1 2 | xargs -n1 ./bad`, `env ./bad`.
it('a file whose interpreter is absent is not found', async () => {
  const sh = shell();
  await sh.run("printf '#!/no/such\\n' > bad");
  expect(await sh.run('xargs -n1 ./bad', { stdin: given('1 2') })).toMatchObject({
    exitCode: 127,
    stderr: 'xargs: ./bad: No such file or directory\n',
  });
  expect(await sh.run('env ./bad')).toMatchObject({
    exitCode: 127,
    stderr: "env: './bad': No such file or directory\n",
  });
});

it('runs what it has before the input ends', async () => {
  const { sh, log, end, settle } = slow();
  let close = (): void => {};
  const chunks = [enc.encode('a\nb')];
  const stdin = {
    read: () =>
      chunks.length > 0
        ? Promise.resolve(chunks.shift()!)
        : new Promise<null>((resolve) => {
            close = () => resolve(null);
          }),
  };
  const run = sh.run('xargs -L1 slow', { stdin });
  await settle();
  expect(log).toEqual(['+a']);
  await end('a');
  close();
  await settle();
  expect(log).toEqual(['+a', '-a', '+b']);
  await end('b');
  expect((await run).exitCode).toBe(0);
});

it('Ctrl+C: nothing more starts, at the input and between runs', async () => {
  const abort = new AbortController();
  const read = (signal?: AbortSignal) =>
    new Promise<null>((resolve) => signal?.addEventListener('abort', () => resolve(null)));
  const waiting = shell().run('xargs echo no', {
    stdin: { read },
    signal: abort.signal,
    awaitAbortSettlement: true,
  });
  await new Promise((resolve) => setImmediate(resolve));
  abort.abort();
  expect(await waiting).toMatchObject({ exitCode: 130, stdout: '' });

  // Live, on a terminal: SIGINT ends xargs too, without a word of what it ended.
  const pressed = new AbortController();
  const sh = shell();
  let runs = 0;
  sh.registerCommand('runs', (_, { signal }) => {
    runs++;
    const ended = { code: null, signal: 'SIGTERM' } as const;
    setImmediate(() => pressed.abort());
    return new Promise((resolve) => signal?.addEventListener('abort', () => resolve(ended)));
  });
  const options = { stdin: given('a b'), signal: pressed.signal, awaitAbortSettlement: true };
  const during = await sh.run('xargs -n1 runs', options);
  expect(during).toMatchObject({ exitCode: 130, stderr: '' });
  expect(runs).toBe(1);

  const signal = AbortSignal.timeout(100);
  const endless = { read: async () => enc.encode('a b c d e f\n') };
  const run = await shell().run('xargs -n1 true', {
    stdin: endless,
    signal,
    awaitAbortSettlement: true,
  });
  expect(run.exitCode).toBe(130);
});

it.each([
  ['SIGTERM', 15],
  ['SIGKILL', 9],
] as const)('one ended by %s', async (signal, number) => {
  const sh = shell();
  sh.registerCommand('killed', async () => ({ code: null, signal }));
  expect(await sh.run('xargs -n1 killed', { stdin: given('a b') })).toMatchObject({
    exitCode: 125,
    stderr: `xargs: killed: terminated by signal ${number}\n`,
  });
});

it('in a job of its own: `$!` is xargs, its programs are its children', async () => {
  const sh = shell();
  const seen: unknown[] = [];
  sh.registerCommand('seen', async (_, ctx) => {
    seen.push(ctx.process);
    return 0;
  });
  const run = await sh.run('echo a b > f; xargs -n1 seen < f & wait; seen & wait; echo $!');
  const [xargs, alone] = [Number(run.stdout) - 1, Number(run.stdout)];
  expect(seen).toEqual([
    { pid: xargs, replace: false },
    { pid: xargs, replace: false },
    { pid: alone, replace: true },
  ]);
});

it('the host is asked for each run', async () => {
  const asked: string[] = [];
  const assertCommand = (name: string, args: readonly string[]) => {
    asked.push([name, ...args].join(' '));
    if (args.includes('c')) throw new Error('not c');
  };
  const run = await shell({ assertCommand }).run('xargs -n1 echo', { stdin: given('a b c d') });
  expect(asked.slice(1)).toEqual(['echo a', 'echo b', 'echo c']);
  expect(run).toMatchObject({ stdout: 'a\nb\n', stderr: 'xargs: not c\n' });
  expect(run.exitCode).not.toBe(0);
});

it('the line `find -delete` gives works, with nothing found too', async () => {
  const refused = await shell().run('find . -delete');
  const [line] = /find … -print0 \| xargs [^)]*/u.exec(refused.stderr)!;
  // `-exec PROGRAM`: that program, never `rm` for it.
  const other = await shell().run('find . -exec node x.js {} +');
  expect(other.stderr).toContain('find … -print0 | xargs -0r node …)');
  // `xargs test` is refused too.
  expect((await shell().run('find . -exec test -f {} +')).stderr).not.toContain('xargs');
  for (const [name, left] of [
    ['none', "a'b\nd\nin\n"],
    ['in', "a'b\nd\n"],
  ] as const) {
    const run = await shell().run(`${line.replace('…', `. -name ${name}`)} && ls`);
    expect(run).toMatchObject({ stdout: left, stderr: '' });
  }
});

it.each([
  ['-p', '-p'],
  ['--interactive', '-p'],
  ['-o', '-o'],
  ['--process-slot-var=X', '--process-slot-var'],
  ['--show-limits', '--show-limits'],
  ['--help', '--help'],
  ['--version', '--version'],
])('%s is refused by name before anything runs', async (option, name) => {
  const run = await shell().run(`xargs ${option} echo`, { stdin: given('a') });
  expect(run.stdout).toBe('');
  expect(run.stderr).toContain(`shell.xargs.${name}`);
  expect(run.exitCode).not.toBe(0);
});

it.each([
  ['ls | xargs', "a'b d in\n", 'xargs: unmatched single quote; by default quotes are special'],
  ['ls -1 in d/ | xargs -I{} echo "<{}>"', '<in>\n<d/:>\n', ''],
  ['find . -name "*n" -print0 | xargs -0 grep -l 1', './in\n', ''],
  ['find . -type f | xargs -d "\\n" rm; ls', 'd\n', ''],
  ['echo in | xargs ls --nope', '', 'shell.ls.--nope'],
  ['echo src/a.ts | xargs dirname | xargs -I% basename %/b.js .js', 'b\n', ''],
  ['echo a b | xargs /bin/echo x', 'x a b\n', ''],
  ['echo A=1 | FOO=3 xargs env | grep FOO', 'FOO=3\n', ''],
  ['echo a b | xargs -n1 sh -c \'echo "$0 $1 $#"\' _', '_ a 1\n_ b 1\n', ''],
  ['echo a b | xargs sh -c \'for f; do echo "$f"; done\' sh', 'a\nb\n', ''],
  [
    'find . -name in -print0 | xargs -0 -I{} sh -c \'echo "<$1>"; exit 3\' _ {}; echo $?',
    '<./in>\n123\n',
    '',
  ],
])('%s', async (line, stdout, stderr) => {
  const run = await shell().run(line);
  if (stderr !== '') expect(run.stderr).toContain(stderr);
  else expect(run).toMatchObject({ stdout, stderr });
});
