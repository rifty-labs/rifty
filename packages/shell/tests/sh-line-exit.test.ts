import { spawnSync } from 'node:child_process';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createShellChildCommands } from '../src/child-commands.ts';
import { Shell } from '../src/index.ts';

/**
 * `exit` and `:` in a `sh -c` line (child_process, npm's script runner): each row holds dash
 * 0.5.12's reading [status, stdout, stderr], checked live where dash is, and rifty's `sh -c`
 * route (`createShellChildCommands`) must give it. `$0` is sh's argv[0]: npm spawns `sh`,
 * Node's `exec` `/bin/sh`.
 */
type Reading = readonly [number, string, string];
const ENV = { PATH: '/usr/bin:/bin' };

async function rifty(line: string, argv0 = 'sh'): Promise<Reading> {
  const fs = new MemoryFsSync();
  const at = { cwd: '/', env: ENV, programs: [] };
  const found = createShellChildCommands({ fileSystem: () => fs }).lookup(argv0, ['-c', line], at);
  if (found.kind !== 'program') throw new Error(`sh lookup: ${found.kind}`);
  const out = { stdout: '', stderr: '' };
  const sink = (stream: keyof typeof out) => ({
    write(chunk: string | Uint8Array) {
      out[stream] += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
    },
  });
  const exit = await found.run({
    ...at,
    stdout: sink('stdout'),
    stderr: sink('stderr'),
    spawn: () => Promise.reject(new Error('no child expected')),
  });
  return [exit.code ?? -1, out.stdout, out.stderr];
}

const hasDash = process.platform === 'linux' && spawnSync('/bin/dash', ['-c', ':']).status === 0;
function dash(line: string, argv0 = 'sh'): Reading {
  const r = spawnSync('/bin/dash', ['-c', line], { argv0, env: ENV, encoding: 'utf8' });
  return [r.status ?? -1, r.stdout, r.stderr];
}

const SEQ = Array.from({ length: 3000 }, (_, i) => `${i + 1}\n`).join('');
const rows: [line: string, reading: Reading, argv0?: string][] = [
  // `npm init -y`'s test script (init-package-json 9.0.1).
  ['echo "Error: no test specified" && exit 1', [1, 'Error: no test specified\n', '']],
  ['exit', [0, '', '']],
  ['exit 3', [3, '', '']],
  ['false; exit', [1, '', '']],
  ['false && exit 5; echo after', [0, 'after\n', '']],
  ['true || exit 5; echo after', [0, 'after\n', '']],
  ['echo a; exit 2; echo b', [2, 'a\n', '']],
  ['exit 1 && echo no', [1, '', '']],
  ['exit 0 || echo no', [0, '', '']],
  ['X=4 exit', [0, '', '']],
  ['"exit" 4', [4, '', '']],
  ['seq 1 3000 && exit 4', [4, SEQ, '']],
  // dash's number(): strtoimax with blanks and a sign around, 0…INT_MAX, status n & 255.
  ['exit 1 2', [1, '', '']],
  ['exit 256', [0, '', '']],
  ['exit 300', [44, '', '']],
  ['exit 007', [7, '', '']],
  ['exit +1', [1, '', '']],
  ['exit -0', [0, '', '']],
  ['exit " 1"', [1, '', '']],
  ['exit "1 "', [1, '', '']],
  ['exit 2147483647', [255, '', '']],
  ['exit -1', [2, '', 'sh: 1: exit: Illegal number: -1\n']],
  ['exit -1', [2, '', '/bin/sh: 1: exit: Illegal number: -1\n'], '/bin/sh'],
  ['exit x; echo after', [2, '', 'sh: 1: exit: Illegal number: x\n']],
  ['exit ""', [2, '', 'sh: 1: exit: Illegal number: \n']],
  ['exit " "', [2, '', 'sh: 1: exit: Illegal number:  \n']],
  ['exit 0x1', [2, '', 'sh: 1: exit: Illegal number: 0x1\n']],
  ['exit 1x', [2, '', 'sh: 1: exit: Illegal number: 1x\n']],
  ['exit 2147483648', [2, '', 'sh: 1: exit: Illegal number: 2147483648\n']],
  // A pipeline stage is a subshell: its `exit` ends the stage; `$?` is the one before the pipeline.
  ['echo hi | exit 3', [3, '', '']],
  ['echo hi | exit 3; echo next', [0, 'next\n', '']],
  ['exit 2 | cat; echo after', [0, 'after\n', '']],
  ['false; true | exit', [1, '', '']],
  ['false | exit', [0, '', '']],
  ['echo a\nexit 3\necho b', [3, 'a\n', '']],
  [':', [0, '', '']],
  [': x y', [0, '', '']],
  ['false || :', [0, '', '']],
  ['false; :', [0, '', '']],
  [': | cat', [0, '', '']],
  [': && echo ok || :', [0, 'ok\n', '']],
  // A special builtin's prefix assignment persists, outside a pipeline stage.
  ['X=7 :; echo "$X"', [0, '7\n', '']],
  ['X=7 :; exit $X', [7, '', '']],
  ['X=7 : | cat; echo "[$X]"', [0, '[]\n', '']],
];

// A failed redirect on a special builtin ends the shell, status 2; a pipeline stage's ends that
// stage. [line, dash's stderr, rifty's]: the redirect diagnostics are the line Shell's own (compat
// row «When a `>` / `>>` target is opened»).
const failedRedirects: [line: string, reading: Reading, dashStderr: string][] = [
  [
    'exit 7 < /missing; echo after',
    [2, '', 'exit: /missing: No such file or directory\n'],
    'sh: 1: cannot open /missing: No such file\n',
  ],
  [
    ': < /missing; echo after',
    [2, '', ':: /missing: No such file or directory\n'],
    'sh: 1: cannot open /missing: No such file\n',
  ],
  [
    ': > /nodir/f; echo after',
    [2, '', ':: redirect write failed: /nodir/f: ENOENT: /nodir/f [EREDIRECT]\n'],
    'sh: 1: cannot create /nodir/f: Directory nonexistent\n',
  ],
  [
    'exit 3 > /nodir/f; echo after',
    [2, '', 'exit: redirect write failed: /nodir/f: ENOENT: /nodir/f [EREDIRECT]\n'],
    'sh: 1: cannot create /nodir/f: Directory nonexistent\n',
  ],
  [
    'echo | exit 3 < /missing',
    [2, '', 'exit: /missing: No such file or directory\n'],
    'sh: 1: cannot open /missing: No such file\n',
  ],
  [
    ': < /missing | cat; echo after',
    [0, 'after\n', ':: /missing: No such file or directory\n'],
    'sh: 1: cannot open /missing: No such file\n',
  ],
];

describe('exit and : in a sh -c line', () => {
  it.each(rows)('%j', async (line, reading, argv0) => {
    if (hasDash) expect(dash(line, argv0)).toEqual(reading);
    expect(await rifty(line, argv0)).toEqual(reading);
  });

  it.each(failedRedirects)('%j', async (line, reading, dashStderr) => {
    if (hasDash) expect(dash(line)).toEqual([reading[0], reading[1], dashStderr]);
    expect(await rifty(line)).toEqual(reading);
  });

  // Declared: the line Shell keeps no line numbers; dash names line 2.
  it('an illegal operand after a newline is a named refusal', async () => {
    const line = 'echo a\nexit x; echo b';
    if (hasDash) expect(dash(line)).toEqual([2, 'a\n', 'sh: 2: exit: Illegal number: x\n']);
    const [status, stdout, stderr] = await rifty(line);
    expect([status, stdout]).toEqual([1, 'a\n']);
    expect(stderr).toContain('shell.exit.line-number');
  });

  // The terminal's own `sh -c` is the same sh line.
  it("the terminal's sh -c line ends at exit", async () => {
    const shell = new Shell({ cwd: '/', env: ENV, execSh: async () => 0 });
    const r = await shell.run('sh -c \'echo "Error: no test specified" && exit 1; echo no\'');
    expect([r.exitCode, r.stdout, r.stderr]).toEqual([1, 'Error: no test specified\n', '']);
  });

  // Pinned, unchanged: `exit` typed at the terminal (an interactive shell ending its session)
  // is a named refusal before anything runs (backlog shell/terminal-exit).
  it('the typed terminal line still refuses exit; : runs there', async () => {
    const shell = new Shell({ cwd: '/', env: ENV });
    await expect(shell.run('echo a; exit')).rejects.toMatchObject({ feature: 'shell.builtin' });
    expect((await shell.run(': x && echo ran')).stdout).toBe('ran\n');
    // The terminal is bash's (non-POSIX mode): `:` is no special builtin there.
    const after = await shell.run(': < /missing; echo after');
    expect([after.exitCode, after.stdout]).toEqual([0, 'after\n']);
    await shell.run('X=7 :');
    expect((await shell.run('echo "[$X]"')).stdout).toBe('[]\n');
  });

  // A Shell's later line runs whole after an earlier one's `exit`; a background job keeps `exit`.
  it('a sh Shell ends only the line that ran exit; its background job runs exit', async () => {
    const shell = new Shell({ cwd: '/', env: ENV, shName: 'sh' });
    expect((await shell.run('exit 5')).exitCode).toBe(5);
    expect((await shell.run('echo a; echo b')).stdout).toBe('a\nb\n');
    const chunks: string[] = [];
    let done = (): void => {};
    const ended = new Promise<void>((resolve) => {
      done = resolve;
    });
    await shell.run('exit 3 &', {
      onChunk: (chunk) => {
        chunks.push(chunk);
        if (chunk.includes('Exit')) done();
      },
    });
    await ended;
    expect(chunks.join('')).toBe('[1] Running exit 3\n[1] Exit 3 exit 3\n');
  });

  // dash: `false; exit & wait $!` → 1; a job's `exit x` after a newline names line 2.
  it.each([
    ['false; exit &', '[1] Running exit\n[1] Exit 1 exit\n'],
    [
      'echo a\nexit x &',
      'a\n[1] Running exit x\nexit: Not implemented: shell.exit.line-number (exit x)\n[1] Exit 1 exit x\n',
    ],
  ])('a background exit sees the status and line where it started: %j', async (line, output) => {
    if (hasDash) {
      const waited = dash(`${line}\nwait $!; echo "status $?"`);
      expect(waited[1]).toContain(line.startsWith('false') ? 'status 1' : 'status 2');
    }
    const shell = new Shell({ cwd: '/', env: ENV, shName: 'sh' });
    const chunks: string[] = [];
    let done = (): void => {};
    const ended = new Promise<void>((resolve) => {
      done = resolve;
    });
    await shell.run(line, {
      onChunk: (chunk) => {
        chunks.push(chunk);
        if (/\] (Done|Exit)/u.test(chunk)) done();
      },
    });
    await ended;
    expect(chunks.join('')).toBe(output);
  });
});
