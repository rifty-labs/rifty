/** `kill`, `wait`, `jobs`: the lines, and how a live shell is asked (`capture.ts`, `jobs.test.ts`). */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const ENV = { PATH: '/usr/bin:/bin', HOME: '/home/web', LC_ALL: 'C.UTF-8' };

/** Pids differ, and bash and dash name the line of a `-c`. */
export const same = (text: string): string =>
  text
    .replaceAll('\r', '')
    .replace(/^bash: line \d+: /gmu, 'bash: ')
    .replace(/^sh: \d+: /gmu, 'sh: ')
    .replace(/\(\d+\) - /gu, '(PID) - ')
    .replace(/(\[\d+\](?: ?[-+ ])? )\d+(?= |$)/gmu, '$1PID')
    .replace(/\bpid \d+ is/gu, 'pid PID is')
    .replace(/^(bash: )\d+ /gmu, '$1PID ');

export interface Answer {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export async function live(path: string, argv0: string, line: string): Promise<Answer> {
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

/** What each kind of subshell has of its shell's list: all of it, or `$!` alone. */
const ASK =
  'jobs; kill -0 %1; echo $?; wait $e; echo $?; wait $p; echo $?; [ $! = $e ]; echo $?; kill %1; echo $?';
const FORKS = [
  `x=$(${ASK}); echo "$x"`,
  `f() { ${ASK}; }; x=$(f); echo "$x"`,
  `x=$( (${ASK}) ); echo "$x"`,
  `x=$({ ${ASK}; } | cat); echo "$x"`,
  `(${ASK})`,
  `: | { ${ASK}; }`,
  `{ (:); ${ASK}; } | cat`,
  `f() { ${ASK}; }; f | cat`,
  `eval '${ASK}' | cat`,
  `{ ${ASK}; } & wait $!`,
  'jobs | cat; : | jobs; command jobs | cat; X=1 jobs -p | wc -l; (jobs | cat); x=$(jobs | cat); echo "$x"',
  'kill %1 | cat; wait $e | cat; x=$(kill %1 | cat); echo "$x"',
  'x=$(sleep 0.01 & jobs; jobs); echo "$x"; jobs; jobs',
  // The words of a stage or a job are read before its list is gone.
  'kill $(jobs -p) 2>/dev/null | cat',
  'kill $(jobs -p) 2>/dev/null & wait $!',
  ': | kill -9 $(jobs -p) 2>/dev/null',
  'j=jobs; $j -p | wc -l; jobs -p & wait $!; eval "sleep 0.01 & wait \\$!; echo \\$?" | cat',
  'jobs -p | while read q; do kill $q 2>/dev/null; done',
].map((fork) => `sleep 0.5 & p=$!; false & e=$!; sleep 0.1; ${fork}; wait $p; echo $?`);

/** What `wait` alone forgets. */
const WAITS = [
  'sleep 0.3 & sleep 0.1 & wait; wait $!; echo $?',
  '(exit 3) & a=$!; (exit 4) & b=$!; sleep 0.1; wait $a; wait $b; kill -0 %1; echo $?; kill -0 %+; echo $?; wait %2; echo $?',
  'false & a=$!; (exit 3) & b=$!; sleep 0.1; wait; wait $a; echo $?; wait $b; echo $?',
  'false & a=$!; (exit 3) & b=$!; wait $a; wait $b; wait; wait $a; echo $?; wait $b; echo $?',
  'false & a=$!; sleep 0.2 & b=$!; sleep 0.1; wait; wait $a; echo $?; wait $b; echo $?',
  'sleep 0.2 & b=$!; false & a=$!; sleep 0.1; wait; jobs; wait $a; echo $?; wait $b; echo $?',
  'false & a=$!; sleep 0.1; wait %1; wait; wait $a; echo $?',
  'false & a=$!; sleep 0.1; jobs; wait; wait $a; echo $?',
  'false & a=$!; sleep 0.1; wait; wait; wait $a; echo $?; wait; wait $a; echo $?',
];

/** Both shells take these; their answers differ from each other. */
export const LINES = [
  ...FORKS,
  ...WAITS,
  'sleep 0.3 & f() { echo "$#" $(jobs -p); }; f $(jobs -p) | cat; f $(jobs -p) & wait $!',
  "sleep 0.3 & n() { echo $#; }; X=$(jobs -p) eval 'n $X' | cat; n $(jobs -p) $(jobs -p | wc -l) & wait $!; { n $(jobs -p); } | cat",
  'false & sleep 0.1; jobs %1 %1; echo $?; true & sleep 0.1; jobs %1 %9 %1; echo $?',
  'sleep 0.2 & jobs %sleep; echo $?; jobs %?ee; echo $?; kill -0 %sl; echo $?; wait %sleep; echo $?',
  'sleep 0.2 & jobs -p -l | wc -w; jobs -l -p | wc -w; jobs -lp | wc -w; jobs -pl | wc -w',
  '(exit 6) & b=$!; sleep 0.1; wait $b 999999; echo $?; wait 999999 $b; echo $?; wait $b %9; echo $?',
  '! false & wait $!; echo $?; ! true | false & wait $!; echo $?; : && ! true & wait $!; echo $?',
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
  'kill -V; echo $?; kill --version; echo $?',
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
  // One that ended before the `wait` keeps its status.
  '(exit 3) & p=$!; sleep 0.2; wait; wait $p; echo $?',
  // A job's shell has a list of its own, and `$!` of the one it was forked from.
  'f() { jobs; kill $(jobs -p) 2>/dev/null; }; sleep 50 & p=$!; f & wait $!; kill -0 $p; echo $?; kill $p',
  'sleep 50 & p=$!; { [ $! = $p ] && kill %1; } & wait $!; echo $?; kill -0 $p; echo $?; kill $p',
  'sleep 50 & p=$!; x=$(jobs | wc -l); echo $x; jobs -p | wc -l; kill $p',
  // Functions, `eval`: a job of its own, and a job it starts.
  'set -u; f() { echo $nope; }; f & wait $!; echo $?; { f; } & wait $!; echo $?',
  "set -u; eval '{ echo $nope; }' & wait $!; echo $?",
  'set -u; set -o pipefail; f() { echo $nope; }; f | :; echo $?',
  'f() { sleep 50; echo no; }; f & kill $!; wait $!; echo $?',
  'f() { return 7; }; f & wait $!; echo $?; g() { exit 6; }; g & wait $!; echo $?',
  'f() { sleep 50 & return 4; }; f; echo $?; kill -0 $!; echo $?; kill $!; wait $!; echo $?',
  'f() { (exit 3) & wait $!; echo "in $?"; }; f; wait $!; echo $?',
  'f() { local p; sleep 50 & p=$!; kill $p; wait $p; echo $?; }; f; echo "[$p]"',
  'g() { return 9; }; f() { g & wait $!; echo "in $?"; return 2; }; f & wait $!; echo $?',
  'f() { wait; echo $?; echo "$!" | wc -l; }; sleep 0.05 & f',
  'f() { jobs; }; sleep 50 & sleep 0.05; f; kill $!',
  'eval "sleep 50 &"; kill $!; wait $!; echo $?; eval "exit 3" & wait $!; echo $?',
  // dash keeps the status of a job waited for until it needs its place on the list.
  ...['/bin/true', ': | :', 'x=$(:) :', ':', '< /dev/null'].map(
    (then) =>
      `false & p=$!; (exit 3) & q=$!; wait $p $q; ${then}; wait $p; echo $?; wait $q; echo $?`,
  ),
  'false & p=$!; (exit 3) & q=$!; wait $p $q; sleep 0.1 & jobs; wait $p; echo $?; wait',
  'sleep 0.3 & true & false & sleep 0.05; jobs %+; jobs %-; jobs; jobs %+; jobs %-; wait',
  'sleep 0.3 & sleep 0.1 & wait $!; sleep 0.6 & jobs %+; jobs %-; wait %1; echo $?; jobs; wait',
];

/** bash's own: in a dash `-c` line `%n` names a group that is not there. */
export const BASH = [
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
  // However it is named, the first `wait` leaves it on the list and the second does not.
  '(exit 3) & wait %1; wait %1; echo $?; wait %1; echo $?',
  '(exit 3) & wait $!; wait %1; echo $?; wait $!; echo $?; kill -0 %1; echo $?',
  'sleep 0.3 & sleep 0.1 & wait %2; kill -0 %2; echo $?; kill -0 %-; echo $?; wait %1; echo $?',
  // A waited for job is off the list, and not the current one, once the shell forked or `jobs` ran.
  ...[
    '/bin/true',
    '(:)',
    ': | :',
    'x=$(:)',
    'f() { /bin/true; }; f',
    ':; echo; kill -0 $p',
    'x=$(:) :',
    '< /dev/null',
  ].map((then) => `sleep 0.4 & p=$!; false & wait $!; ${then}; kill %+; wait $p; echo $?`),
  'sleep 50 & p=$!; false & wait $!; jobs; kill %+; wait $p; echo $?',
  'f() { sleep 50; echo no; }; f & jobs; kill %1; wait %1; echo $?',
  'f() { sleep 50 & return 4; }; f; jobs; kill %1; wait %1; echo $?',
];

/** Until the shell has seen the end of job `$p` (`$!`): then the next prompt tells of it. */
const gone = (pid = '$!'): string => `while kill -0 ${pid} 2>/dev/null; do sleep 0.02; done`;

/** Each its own session of typed lines. */
export const SESSIONS: readonly (readonly string[])[] = [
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
  ['false', '', 'echo $?'],
  ['false & wait $!', 'wait', 'wait $!', 'echo $?'],
  ['sleep 0.1 & wait', 'wait $!', 'echo $?', 'false & p=$!; sleep 0.2; wait; wait $p', 'echo $?'],
  ['f() { sleep 50; echo no; }', 'f &', 'jobs', 'kill %1', gone(), 'jobs'],
  [
    'f() { sleep 50 & return 3; }',
    'f',
    'echo $?',
    'jobs',
    'kill $!',
    gone(),
    'f; kill -9 %1; wait %1',
  ],
];

export async function typed(lines: readonly string[]): Promise<string> {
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

/** dash's lines: `%n` too, which it answers without a group to signal. */
export const DASH = [...LINES, 'sleep 0.05 & kill %1; echo $?; wait %1; echo $?'];
