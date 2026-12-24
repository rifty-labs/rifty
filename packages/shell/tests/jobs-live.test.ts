/** `kill`, `wait`, `jobs`, `$!` and the notices of jobs, as live bash 5 and dash 0.5.12 have them. */
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

const ENV = { PATH: '/usr/bin:/bin', HOME: '/home/web', LC_ALL: 'C.UTF-8' };

/** Pids differ, and bash and dash name the line of a `-c`. */
const same = (text: string): string =>
  text
    .replaceAll('\r', '')
    .replace(/^bash: line \d+: /gmu, 'bash: ')
    .replace(/^sh: \d+: /gmu, 'sh: ')
    .replace(/\(\d+\) - /gu, '(PID) - ')
    .replace(/(\[\d+\](?: ?[-+ ])? )\d+(?= |$)/gmu, '$1PID')
    .replace(/\bpid \d+ is/gu, 'pid PID is')
    .replace(/^(bash: )\d+ /gmu, '$1PID ');

interface Answer {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

async function live(path: string, argv0: string, line: string): Promise<Answer> {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-jobs-'));
  try {
    const run = spawn(path, ['-c', line], { argv0, cwd, env: ENV, timeout: 10_000 });
    const text = { stdout: '', stderr: '' };
    for (const stream of ['stdout', 'stderr'] as const)
      run[stream].setEncoding('utf8').on('data', (chunk) => {
        text[stream] += chunk;
      });
    const [status] = await once(run, 'close');
    return { status, stdout: same(text.stdout), stderr: same(text.stderr) };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function rifty(line: string, shName?: string): Promise<Answer> {
  const shell = new Shell({ cwd: '/', env: ENV, shName, fileSystem: new MemoryFsSync() });
  try {
    const { exitCode, stdout, stderr } = await shell.run(line);
    return { status: exitCode, stdout: same(stdout), stderr: same(stderr) };
  } finally {
    await shell.dispose();
  }
}

/** Both shells take these; their answers differ from each other. */
const LINES = [
  // The form agents write.
  'sleep 50 & PID=$!; kill $PID; wait $PID; echo "w=$?"',
  'sleep 50 & kill -9 $!; wait $!; echo "w=$?"',
  'sleep 50 & kill -s KILL $!; wait; echo "w=$?"',
  '(exit 7) & wait $!; echo "w=$?"; wait $!; echo "again=$?"',
  'sleep 0.05 & wait; echo "w=$?"; kill $!; echo "k=$?"',
  'sleep 50 & kill -0 $!; echo $?; kill $!; wait $! ; kill -0 $! 2>/dev/null || echo gone',
  'sleep 50 & a=$!; sleep 50 & b=$!; kill -9 $a 999999; echo "k=$?"; wait $a; echo $?; kill -9 $b; wait $a $b; echo $?',
  'echo "[$!]"; echo "${!:-none}"; sleep 50 & x=${!:+set}; echo $x; kill $!',
  'set -u; echo "$!"; echo no',
  'wait; echo $?; wait 999999; echo $?; wait %3; echo $?; wait abc; echo $?; wait %; echo $?; wait %%; echo $?',
  'wait -Z; echo $?; jobs -Z; echo $?; jobs; echo $?; jobs %4; echo $?',
  'kill 999999; echo $?; kill abc; echo $?; kill; echo $?; kill ""; echo $?; kill 0x1; echo $?; kill -9; echo $?',
  'kill -0 1; echo $?; kill 1; echo $?; kill -9 1 999999; echo $?',
  'kill -FOO 1; echo $?; kill -s; echo $?; kill -s BAD 1; echo $?; kill -TERM; echo $?; kill --; echo $?',
  'kill %1; echo $?; kill %; echo $?; kill %%; echo $?; kill %foo; echo $?; kill %+; echo $?',
  'kill -l; echo $?',
  'kill -l 9; kill -l 137; kill -l 1; kill -l 64; kill -l 40; echo $?; kill -l 99; echo $?; kill -l 0; echo $?',
  'kill -l TERM; echo $?; kill -l sigkill; echo $?; kill -l 15 9; kill -l nope; echo $?',
  'sleep 50 & kill -15 -- $!; echo $?; kill -9 $! 2>/dev/null; echo',
  'sleep 50 & kill -n 9 $!; echo $?; kill -9 $! 2>/dev/null; echo',
  'sleep 50 & kill -sigterm $!; echo $?; kill -9 $! 2>/dev/null; echo',
  'sleep 50 & kill -s term $!; echo $?; sleep 50 & kill -s 9 $!; echo $?; sleep 50 & kill -s 0 $!; echo $?; kill $!',
  'sleep 50 & (wait $!; echo $?; [ -n "$!" ] && echo same); kill $!',
  '(sleep 0.05 & wait $!; echo "in $?"); echo "[$!]"',
  '{ sleep 50 & } ; kill $!; wait $!; echo $?',
  'sleep 50 & sleep 0.05; jobs; kill $!; wait; jobs; echo end',
  'false & sleep 0.05; jobs; jobs; echo end',
  '(exit 3) & sleep 0.05; jobs -l | wc -l; echo end',
  'sleep 50 & x=$!; sleep 51 & sleep 0.02; jobs %1; kill $!; wait $!; echo $?; jobs %2; echo $?; kill %1 $x 2>/dev/null; echo',
  'sleep 50 & kill $!; wait %1; jobs; echo end',
  'sleep 50 & kill $!; wait $!; wait $!; echo $?; jobs; jobs; wait $!; echo $?',
  '(exit 3) & wait $!; kill %1 2>/dev/null; sleep 50 & sleep 0.02; jobs | wc -l; kill $!',
  'sleep 0.05 & wait $!; echo $?; sleep 50 & jobs | wc -l; kill $!',
  'sleep 50 & kill $!; wait; wait $!; echo $?; jobs',
  'for i in 1 2 3; do sleep 0.0$i & done; wait; echo "all $?"',
  'kill -USR1 $! 2>/dev/null; echo $?; sleep 50 & kill -USR1 $!; wait $!; echo $?',
  'sleep 50 & kill -CONT $!; kill -WINCH $!; echo $?; kill -HUP $!; wait $!; echo $?',
  'command kill -0 1; echo $?; command -v kill wait jobs',
];

/** bash's own: in a dash `-c` line `%n` names a group that is not there. */
const BASH = [
  'for i in 1 2 3; do sleep 50 & p="$p $!"; done; kill $p; wait $p; echo $?',
  'sleep 50 & kill %1; echo $?; wait %1; echo $?; jobs',
  // A job waited for by pid is off the list at the next `&`: `%1` is the new one.
  '(exit 7) & wait $!; jobs; sleep 50 & jobs; kill %1; wait $!; echo $?',
  'sleep 50 & kill $!; wait $!; sleep 50 & kill %1; echo $?; wait %1; echo $?',
  // `kill %1` of an ended job has nothing to do, and puts it back on the list.
  'sleep 0.05 & wait $!; kill %1; echo $?; kill -9 %1; echo $?; jobs %1; wait %1; echo $?',
  'false & wait $!; kill %1; sleep 50 & jobs; kill %2; echo $?',
  'sleep 0.05 & sleep 0.3; kill %1; echo $?; jobs; kill %1; echo $?',
  'sleep 50 & jobs %-; kill %-; echo $?; wait $!; echo $?',
  'sleep 50 & sleep 51 & sleep 0.05 & sleep 0.3; sleep 52 & jobs; kill %1 %2 %4; echo $?',
  'sleep 50 & sleep 50 & kill %1 %2; echo $?; wait %1 %2; echo $?',
  'sleep 50 & sleep 60 & kill %sle; echo $?; kill %?60; echo $?; kill %-; echo $?; kill %7; echo $?',
  'sleep 50 & sleep 60 & jobs; kill %+; wait %+; echo $?; jobs; kill %%; echo $?',
  'sleep 50 & kill -L 9; kill -n9 %1; echo $?',
  'sleep 50 & jobs -p | wc -l; (kill %1; jobs); echo $?; kill $(jobs -p); wait $!; echo $?',
];

const has = (path: string): boolean => spawnSync(path, ['-c', ':']).status === 0;

describe.runIf(has('/usr/bin/bash'))('a line without a terminal, against live bash', () => {
  it.concurrent.each([...LINES, ...BASH])('%s', async (line) => {
    const [ours, theirs] = await Promise.all([rifty(line), live('/usr/bin/bash', 'bash', line)]);
    expect(ours).toEqual(theirs);
  });
});

/**
 * dash's `wait` names the signal that ended a job, unless dash had noted the end before: a race of
 * its own (live, silent in 1 of 300 runs of `kill $!; wait $!`). Its text is recorded below.
 */
const untold = (answer: Answer): Answer => ({
  ...answer,
  stderr: answer.stderr.replace(/^(?:Terminated|Killed|Hangup|User defined signal 1)\n/gmu, ''),
});

describe.runIf(has('/usr/bin/dash'))('sh -c, against live dash', () => {
  it.concurrent.each([...LINES, 'sleep 0.05 & kill %1; echo $?; wait %1; echo $?'])(
    '%s',
    async (line) => {
      const [ours, theirs] = await Promise.all([
        rifty(line, 'sh'),
        live('/usr/bin/dash', 'sh', line),
      ]);
      expect(untold(ours)).toEqual(untold(theirs));
    },
  );
});

it.each([
  ['sleep 50 & kill $!; wait $!; echo $?', 'Terminated\n', '143\n'],
  ['sleep 50 & kill -9 $!; wait $!; echo $?', 'Killed\n', '137\n'],
  ['sleep 50 & kill $!; wait; echo $?', '', '0\n'],
])('sh -c, recorded from dash 0.5.12: %s', async (line, stderr, stdout) => {
  expect(await rifty(line, 'sh')).toEqual({ status: 0, stderr, stdout });
});

/** Until the shell has seen the end of job `$p` (`$!`): then the next prompt tells of it. */
const gone = (pid = '$!'): string => `while kill -0 ${pid} 2>/dev/null; do sleep 0.02; done`;

/** Each its own session of typed lines. */
const SESSIONS: readonly (readonly string[])[] = [
  ['sleep 50 &', 'kill %1', gone(), 'jobs', 'kill %1'],
  ['sleep 50 &', 'kill -9 $!; wait $!', 'echo $?', 'wait $!', 'echo $?'],
  [
    ...['sleep 50 & p=$!; sleep 60 &', 'jobs', 'jobs -l', 'kill -9 %1', gone('$p')],
    ...['kill -s INT %2', gone()],
  ],
  ['false & wait', 'echo $?', 'false && echo no &', gone(), ''],
  ['sleep 0.02 &', gone(), 'sleep 50 &', 'jobs', 'kill %%', gone(), 'jobs'],
  [
    ...['sleep 50 &', 'sleep 51 & p=$!', 'sleep 52 & q=$!', 'kill %2', gone('$p'), 'jobs'],
    ...['sleep 53 &', 'jobs', 'kill %-', gone('$q'), 'jobs'],
  ],
  ['(sleep 50 & kill $!)', 'echo $?', 'jobs', '{ sleep 50 & }', 'kill -9 %1; wait %1'],
];

async function typed(lines: readonly string[]): Promise<string> {
  const run = spawn(
    '/usr/bin/script',
    ['-qec', 'bash --norc --noprofile --noediting -i', '/dev/null'],
    {
      env: { ...ENV, PS1: '', PS2: '', TERM: 'dumb' },
      timeout: 20_000,
    },
  );
  let text = '';
  run.stdout.setEncoding('utf8').on('data', (chunk) => {
    text += chunk;
  });
  run.stdin.write('stty -echo; PS1=; echo REA""DY\n');
  while (!text.includes('READY\r\n')) await once(run.stdout, 'data');
  const from = text.lastIndexOf('READY\r\n') + 'READY\r\n'.length;
  run.stdin.write(`${lines.join('\n')}\necho FINI""SHED\n`);
  while (!text.includes('FINISHED\r\n', from)) await once(run.stdout, 'data');
  const closed = once(run, 'close');
  run.stdin.end('exit\nexit\n');
  await closed;
  return same(text.slice(from, text.indexOf('FINISHED\r\n', from)));
}

describe.runIf(has('/usr/bin/bash'))('typed lines, against live interactive bash', () => {
  it.concurrent.each(SESSIONS.map((lines) => [lines.join(' ⏎ '), lines] as const))(
    '%s',
    async (_name, lines) => {
      const shell = new Shell({ cwd: '/', env: ENV, fileSystem: new MemoryFsSync() });
      const terminalInput = { raw: false, setRaw: () => {} };
      let ours = '';
      const onChunk = (chunk: string): void => {
        ours += chunk;
      };
      for (const line of lines) await shell.run(line, { isTTY: true, terminalInput, onChunk });
      await shell.dispose();
      expect(same(ours)).toBe(await typed(lines));
    },
  );
});
