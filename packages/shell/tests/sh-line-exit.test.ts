import { spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it, vi } from 'vitest';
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
// stage.
rows.push(
  ...[
    ['exit 7 < /missing; echo after', '', 'open /missing: No such file'],
    [': < /missing; echo after', '', 'open /missing: No such file'],
    [': > /nodir/f; echo after', '', 'create /nodir/f: Directory nonexistent'],
    ['exit 3 > /nodir/f; echo after', '', 'create /nodir/f: Directory nonexistent'],
    ['echo | exit 3 < /missing', '', 'open /missing: No such file'],
    [': < /missing | cat; echo after', 'after\n', 'open /missing: No such file'],
  ].map(([line, stdout, why]): [string, Reading] => [
    line!,
    [stdout ? 0 : 2, stdout!, `sh: 1: cannot ${why}\n`],
  ]),
  // The diagnostic names the line the command is on.
  ['echo a\nexit x; echo b', [2, 'a\n', 'sh: 2: exit: Illegal number: x\n']],
);

/** `killed <SIGNAL>`: a program that signal ends. */
const KILLED = ['SIGKILL', 'SIGTERM', 'SIGINT', 'SIGHUP'] as const;
type Killed = (typeof KILLED)[number];

describe('a program of a sh -c line ended by a signal', () => {
  // [status, signal] of sh itself.
  const lines: [
    line: string,
    reading: (signal: Killed) => readonly [number | null, string | null],
  ][] = [
    ['node killed', (signal) => [128 + constants.signals[signal], null]],
    ['true; node killed', (signal) => [128 + constants.signals[signal], null]],
    ['false || node killed', (signal) => [128 + constants.signals[signal], null]],
    ['true | node killed', (signal) => [128 + constants.signals[signal], null]],
    ['node killed; exit', (signal) => [128 + constants.signals[signal], null]],
    ['node killed; echo $?', () => [0, null]],
  ];
  const cases = KILLED.flatMap((signal) =>
    lines.map(([line, reading]) => [line, signal, reading(signal)] as const),
  );

  it.each(cases)('is its status: %s, %s', async (line, signal, reading) => {
    if (hasDash) {
      const kill = `"${process.execPath}" -e "process.kill(process.pid,'${signal}');setTimeout(()=>{},9e3)"`;
      const live = spawnSync('/bin/dash', ['-c', line.replace('node killed', kill)], { env: ENV });
      expect([live.status, live.signal]).toEqual(reading);
    }
    const fs = new MemoryFsSync();
    const at = { cwd: '/', env: ENV, programs: [] };
    const found = createShellChildCommands({ fileSystem: () => fs }).lookup('sh', ['-c', line], at);
    if (found.kind !== 'program') throw new Error(`sh lookup: ${found.kind}`);
    const sink = { write() {} };
    const spawn = async () => ({ code: null, signal });
    const exit = await found.run({ ...at, stdout: sink, stderr: sink, spawn });
    expect([exit.code, exit.signal]).toEqual(reading);
  });
});

describe('exit and : in a sh -c line', () => {
  it.each(rows)('%j', async (line, reading, argv0) => {
    if (hasDash) expect(dash(line, argv0)).toEqual(reading);
    expect(await rifty(line, argv0)).toEqual(reading);
  });

  // The terminal's own `sh -c` is the same sh line.
  it("the terminal's sh -c line ends at exit", async () => {
    const shell = new Shell({ cwd: '/', env: ENV, execSh: async () => 0 });
    const r = await shell.run('sh -c \'echo "Error: no test specified" && exit 1; echo no\'');
    expect([r.exitCode, r.stdout, r.stderr]).toEqual([1, 'Error: no test specified\n', '']);
  });

  it('at the terminal : is no special builtin', async () => {
    // bash's (non-POSIX mode).
    const shell = new Shell({ cwd: '/', env: ENV });
    const after = await shell.run(': < /missing; echo after');
    expect([after.exitCode, after.stdout]).toEqual([0, 'after\n']);
    await shell.run('X=7 :');
    expect((await shell.run('echo "[$X]"')).stdout).toBe('[]\n');
  });

  // A Shell's later line runs whole after an earlier one's `exit`.
  it('a sh Shell ends only the line that ran exit', async () => {
    const shell = new Shell({ cwd: '/', env: ENV, shName: 'sh' });
    expect((await shell.run('exit 5')).exitCode).toBe(5);
    expect((await shell.run('echo a; echo b')).stdout).toBe('a\nb\n');
  });

  it.each([
    ['false; exit &', '[1] + Done(1)                    \n', ''],
    ['exit 3 &', '[1] + Done(3)                    \n', ''],
    ['echo a\nexit x &', '[1] + Done(2)                    \n', 'sh: 2: exit: Illegal number: x\n'],
  ])('a background exit sees the status and line it started on: %j', async (line, jobs, stderr) => {
    if (hasDash) {
      const waited = dash(`${line}\nwait $!; echo "status $?"`);
      expect(waited[1]).toContain(`status ${/Done\((\d)/u.exec(jobs)?.[1]}`);
      expect(waited[2]).toBe(stderr);
    }
    const shell = new Shell({ cwd: '/', env: ENV, shName: 'sh' });
    const r = await shell.run(line);
    let listed = '';
    await vi.waitFor(async () => {
      listed = (await shell.run('jobs')).stdout;
      expect(listed).toContain('Done');
    });
    expect(listed).toBe(jobs);
    expect(r.stdout).toBe(line.startsWith('echo') ? 'a\n' : '');
    expect(r.stderr).toBe(stderr);
  });
});

// Declared in backlog/shell/sh-executor-dash-differences.
describe('declared differences from dash in a sh -c line', () => {
  it.each<[string, Reading, Reading]>([
    ['echo "a\\tb"', [0, 'a\tb\n', ''], [0, 'a\\tb\n', '']],
    ['echo -e x', [0, '-e x\n', ''], [0, 'x\n', '']],
  ])('%j', async (line, linux, ours) => {
    if (hasDash) expect(dash(line)).toEqual(linux);
    expect(await rifty(line)).toEqual(ours);
  });

  it("a syntax error is status 1 in rifty's words, nothing run", async () => {
    const line = 'echo a; ! ! true';
    if (hasDash) expect(dash(line)).toEqual([2, '', 'sh: 1: Syntax error: "!" unexpected\n']);
    const shell = new Shell({ cwd: '/', env: ENV, execSh: async () => 0 });
    const r = await shell.run(`sh -c '${line}'`);
    expect([r.exitCode, r.stdout, r.stderr]).toEqual([
      1,
      '',
      "sh: shell: syntax error near unexpected token `!'\n",
    ]);
  });

  it("globs are bash's: `[^a]` negates, `?` takes a character", async () => {
    const fs = new MemoryFsSync();
    for (const name of ['a.js', 'b.js', 'café.js']) fs.writeFileSync(`/${name}`, new Uint8Array());
    const shell = new Shell({ cwd: '/', env: ENV, fileSystem: fs, shName: 'sh' });
    expect((await shell.run('echo [^a].js caf?.js')).stdout).toBe('b.js café.js\n'); // dash: a.js caf?.js
  });

  it('an fd above 2 stays in the shell that opened it', async () => {
    const shell = new Shell({ cwd: '/', env: ENV, execSh: async () => 0 });
    const r = await shell.run("sh -c 'echo x >&3' 3>&1");
    expect([r.exitCode, r.stdout, r.stderr]).toEqual([2, '', 'sh: 1: 3: Bad file descriptor\n']);
  });
});
