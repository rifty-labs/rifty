import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ProcessRow, Shell, type ShellProcesses } from '../src/index.ts';
import { ownProcesses } from '../src/processes.ts';

/**
 * `pgrep`, `pkill -0` against procps 4.0.4 over the same processes: children of this one, whose
 * rows rifty's table holds as the shell of a real machine would list them.
 */
const children: ChildProcess[] = [];
let rows: ProcessRow[] = [];
const cmdline = (pid: number): string =>
  readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0+$/u, '').replaceAll('\0', ' ');

const procps = ((): boolean => {
  const { stdout } = spawnSync('/usr/bin/pgrep', ['-V'], { encoding: 'utf8' });
  return stdout?.includes('procps-ng 4.') ?? false;
})();

describe.runIf(procps)('pgrep and pkill as procps', () => {
  beforeAll(async () => {
    const start = (file: string, args: string[], argv0 = file): Promise<void> => {
      const child = spawn(file, args, { argv0, stdio: ['ignore', 'pipe', 'ignore'] });
      children.push(child);
      return new Promise((resolve) => child.once('spawn', () => resolve()));
    };
    await start('/usr/bin/sleep', ['7101'], 'sleep');
    await start('/usr/bin/sleep', ['7102'], 'sleep');
    await start('/usr/bin/tail', ['-f', '/dev/null']);
    const js = 'console.log("up"); setInterval(() => {}, 1e6)';
    await start(process.execPath, ['-e', js, '--', '--port=7103', 'A b'], 'node');
    // Its main thread has its name once its script runs.
    await new Promise((resolve) => children.at(-1)!.stdout!.once('data', resolve));
    rows = children.map(({ pid }) => ({ pid: pid!, ppid: process.pid, command: cmdline(pid!) }));
  });
  afterAll(() => {
    for (const child of children) child.kill('SIGKILL');
  });

  const table = (): ShellProcesses => ({
    ...ownProcesses(),
    list: () => rows,
    signal: (pid) => (rows.some((row) => row.pid === pid) ? 'ok' : 'ESRCH'),
  });
  const names = (text: string): string =>
    rows.reduce((all, { pid }, at) => all.replaceAll(String(pid), `<${at}>`), text);
  /** rifty prints the first line of the usage text. */
  const usage = (text: string): string =>
    text.replace(/\n?Usage:\n( .*\n)[\s\S]*$/u, '\nUsage:\n$1');

  it.each([
    'pgrep sleep',
    'pgrep -x sleep',
    'pgrep -x slee',
    'pgrep SLEEP',
    'pgrep -i SLEEP',
    'pgrep -l sleep',
    'pgrep -a sleep',
    'pgrep -af 710',
    'pgrep -fa 710',
    'pgrep -lf 710',
    'pgrep -la sleep',
    'pgrep -c sleep',
    'pgrep -cf 7101',
    'pgrep -c nosuch',
    'pgrep nosuch',
    'pgrep node',
    'pgrep -x MainThread',
    'pgrep -l Main',
    'pgrep -f node',
    'pgrep -f "node -e"',
    'pgrep -f "port=7103 A b$"',
    'pgrep -af tail',
    'pgrep -l tail',
    'pgrep',
    'pgrep ""',
    'pgrep -d, sleep',
    'pgrep -d " " -l sleep',
    'pgrep -n sleep',
    'pgrep -o sleep',
    'pgrep -no sleep',
    'pgrep -xf "sleep 7101"',
    'pgrep -xf "sleep 710"',
    "pgrep -f '^sleep 71(01|02)$'",
    "pgrep -f '^(sleep|/usr/bin/tail) .*[0l]'",
    "pgrep -f '['",
    "pgrep -f 'a{'",
    "pgrep -f '('",
    "pgrep '*'",
    "pgrep '+a'",
    "pgrep 'x|?'",
    "pgrep -f 'a{x}'",
    "pgrep -f 'a{1,x'",
    "pgrep -f 'a{1,2,3}'",
    "pgrep -f '[{]x|\\\\{'",
    "pgrep -f 'e{2}p 71'",
    "pgrep -f '1{2,1}'",
    'pgrep averyverylongname',
    'pgrep averyverylongna',
    'pgrep -f averyverylongname',
    'pgrep a b',
    'pgrep -f sleep 7101',
    'pgrep -Z x',
    'pgrep -9 sleep',
    'pgrep -e sleep',
    'pgrep --nope x',
    'pgrep --signal 9 sleep',
    'pgrep --full 7101',
    'pgrep --list-full --full 7101',
    'pgrep --exact sleep',
    'pgrep -- sleep',
    'pgrep sleep -a',
    'pgrep -P x sleep',
    'pgrep -P 1,x sleep',
    'pgrep -P 999999 sleep',
    'pkill -0 sleep',
    'pkill -0 nosuch',
    'pkill -0 -e sleep',
    'pkill -0 -c sleep',
    'pkill -0 -ce sleep',
    'pkill -e -0 -f 7101',
    'pkill -f 7101 -0 -e',
    'pkill -0 -l sleep',
    'pkill -0 -a sleep',
    'pkill -0 -v sleep',
    'pkill -NOPE sleep',
    'pkill -99 sleep',
    'pkill -0 -9 sleep',
    'pkill -9f sleep',
    'pkill --signal NOPE sleep',
    'pkill --signal 0 -e sleep',
    'pkill -0',
    'pkill -0 a b',
  ])('%s', async (line) => {
    // Its own children only, whatever else runs on the machine; the last `-P` counts.
    const scoped = line.replace(/^\w+/u, (name) => `${name} -P ${process.pid}`);
    const real = spawnSync('/usr/bin/dash', ['-c', `exec ${scoped}`], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin', LC_ALL: 'C.UTF-8' },
    });
    const shell = new Shell({ processes: table() });
    const { stdout, stderr, exitCode } = await shell.run(scoped);
    expect({ stdout: names(stdout), stderr, exitCode }).toEqual({
      stdout: names(real.stdout),
      stderr: usage(real.stderr),
      exitCode: real.status,
    });
  });

  it('with nothing to match by', async () => {
    for (const name of ['pgrep', 'pkill']) {
      const real = spawnSync(`/usr/bin/${name}`, { argv0: name, encoding: 'utf8' });
      const { stderr, exitCode } = await new Shell({ processes: table() }).run(name);
      expect({ stderr, exitCode }).toEqual({ stderr: real.stderr, exitCode: real.status });
    }
  });

  // `kill` as xargs starts it: a program, not the line's builtin. A and B are live pids.
  it.each([
    '-0 A',
    '-0 A B',
    '-0 A 2147483646',
    '2147483646',
    '-9 2147483646 2147483645',
    '-0 x A',
    '-0 A x',
    'Ax',
    '%1',
    '-0 +A',
    '-s 0 A',
    '--signal 0 A',
    '-sCONT A',
    '-cont A',
    '-SIGCONT A',
    'A -0',
    '-s NOPE A B',
    '-NOPE A',
    '-n 0 A',
    '-0 A -CONT',
    '-s',
    '-9',
    '-- -2147483646',
  ])('kill %s', async (words) => {
    const line = words.replaceAll('A', String(rows[0]!.pid)).replaceAll('B', String(rows[1]!.pid));
    const real = spawnSync('/usr/bin/kill', line.split(' '), { argv0: 'kill', encoding: 'utf8' });
    const shell = new Shell({ processes: table(), program: true });
    const { stdout, stderr, exitCode } = await shell.run(`kill ${line}`);
    expect({ stdout, stderr, exitCode }).toEqual({
      stdout: real.stdout,
      stderr: usage(real.stderr),
      exitCode: real.status,
    });
  });
});

describe('pkill', () => {
  const run = async (line: string, processes?: ShellProcesses) => {
    const shell = new Shell(processes ? { processes } : {});
    const { stdout, stderr, exitCode } = await shell.run(line);
    return `${stdout}${stderr}=${exitCode}`;
  };

  it('ends jobs by the line they run, expanded', async () => {
    const line = 'N=7103; sleep 7101 & sleep $N & sleep 0.01; pkill -9 -f "sleep 7103"; wait $!; ';
    expect(await run(`${line}echo $?; kill -0 %1 && echo on`)).toMatch(/^137\non\n/u);
  });

  it('`xargs kill` and `env kill` start the program', async () => {
    const jobs = 'sleep 7106 & sleep 7107 & sleep 0.01; ';
    const both = 'pgrep -f 710 | xargs kill -9; wait %1; a=$?; wait %2; echo $a $?';
    expect(await run(jobs + both)).toMatch(/^137 137\n/u);
    expect(await run('sleep 9 & env kill -INT $!; wait $!; echo $?')).toMatch(/^130\n/u);
    expect(await run('echo 77 | xargs kill')).toBe('kill: (77): No such process\n=123');
  });

  it('never itself, but the subshell it is in', async () => {
    expect(await run('sleep 7104 & sleep 0.01; pkill -f 7104 & wait $!; echo $?')).toBe('0\n=0');
    expect(await run('pgrep -f 7105 & wait $!; echo $?')).toBe('1\n=0');
  });

  it('says whom it may not signal; one that is gone meanwhile is no failure to tell', async () => {
    const processes: ShellProcesses = {
      ...ownProcesses(),
      list: () => [
        { pid: 1, ppid: 0, command: 'rifty' },
        { pid: 5, ppid: 1, command: 'riftier' },
      ],
      signal: (pid) => (pid === 1 ? 'EPERM' : 'ESRCH'),
    };
    // Live: `pkill -x systemd -P 0`.
    expect(await run('pkill rift', processes)).toBe(
      'pkill: killing pid 1 failed: Operation not permitted\n=1',
    );
  });

  it.each([
    ['pgrep -u root x', 'pgrep: Not implemented: shell.pgrep.-u'],
    ['pgrep --ns 1 x', 'pgrep: Not implemented: shell.pgrep.--ns'],
    ['pkill -g 0', 'pkill: Not implemented: shell.pkill.-g'],
    ['pgrep -v x', 'pgrep: Not implemented: shell.pgrep.-v'],
    ['env kill -l', 'Not implemented: shell.kill.-l'],
    ['env kill -99 5', 'Not implemented: shell.kill.group'],
  ])('refuses %s by name', async (line, message) => {
    expect(await run(line)).toContain(message);
  });
});
