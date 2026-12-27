/**
 * Ctrl-C reaches every shell of the foreground group. Readings: dash 0.5.12 (`sh`) and an
 * interactive bash 5.3.9 (`bash`), each on its own PTY, 2026-12-27.
 */
import type { SignalName } from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { TerminalLineDiscipline } from '../src/index.ts';
import { Shell } from '../src/shell.ts';
import type { ForegroundSignals, RunOptions } from '../src/types.ts';

/** `terminal`: the key goes to what joined the foreground. `process`: the sh is a Worker, its process gets it. */
async function press(
  line: string,
  by: 'terminal' | 'process',
  sh: boolean,
  wait = 20,
  last = false,
  terminal?: TerminalLineDiscipline,
) {
  const programs = new Set<(signal: SignalName) => void>();
  const run = new AbortController();
  const foreground: ForegroundSignals = {
    ending: 'SIGTERM',
    join(deliver) {
      programs.add(deliver);
      return (diedOf) => {
        programs.delete(deliver);
        if (diedOf === 'SIGINT' && programs.size === 0) run.abort();
      };
    },
  };
  let listener: (() => void) | undefined;
  const listenInt: RunOptions['listenInt'] = (next) => {
    listener = next;
  };
  const key = (): void => {
    if (by === 'process' && listener) listener();
    else if (programs.size === 0) run.abort();
    for (const deliver of [...programs]) deliver('SIGINT');
  };
  // A terminal runs a sh as a command of its own shell.
  const nested = sh && by === 'terminal';
  const shell = new Shell({
    fileSystem: new MemoryFsSync(),
    env: { LINE: line },
    ...(sh && !nested && { shName: 'sh' }),
  });
  let out = '';
  let keys = 0;
  const result = await shell.run(nested ? 'sh -c "$LINE"' : line, {
    signal: run.signal,
    last,
    awaitAbortSettlement: true,
    ...(by === 'terminal' ? { foreground } : { listenInt }),
    ...(terminal && { stdin: terminal, terminalInput: terminal, isTTY: true }),
    onChunk: (chunk) => {
      out += chunk;
      if (out.split('READY').length - 1 === keys) return;
      keys++;
      if (wait) setTimeout(key, wait);
      else key();
    },
  });
  expect(programs.size).toBe(0);
  expect(listener).toBeUndefined();
  return [out, result.exit.signal ?? result.exitCode];
}

const GOT = "trap 'echo got:$?' INT; ";
const CLEAN = "trap 'echo clean:$?' EXIT; ";
const HANDLES = (code: number): string =>
  `sh -c 'trap "exit ${code}" INT; echo READY >&2; sleep .3; echo no'`;
const POST = "trap 'echo READY; sleep .3; echo post:$?' EXIT; ";
const SH: readonly [string, string, number | string][] = [
  [`${GOT}(echo READY; sleep .3); echo after:$?`, 'READY\ngot:130\nafter:130\n', 0],
  [`${GOT}x=$(echo READY >&2; sleep .3); echo after:$?`, 'READY\ngot:130\nafter:130\n', 0],
  [`${GOT}echo READY; sleep .3 | cat; echo after:$?`, 'READY\ngot:130\nafter:130\n', 0],
  [
    `${GOT}{ echo READY >&2; sleep .3; echo no; } | cat; echo after:$?`,
    'READY\ngot:130\nafter:130\n',
    0,
  ],
  [`${GOT}echo a | echo ran:$(echo READY >&2; sleep .3); echo $?`, 'READY\ngot:130\n130\n', 0],
  ['(echo ran:$(echo READY >&2; sleep .3); echo no); echo no', 'READY\n', 'SIGINT'],
  [`${GOT}( (echo READY; sleep .3); echo no); echo after:$?`, 'READY\ngot:130\nafter:130\n', 0],
  [
    `${GOT}(trap - INT; echo READY; sleep .3; echo no); echo after:$?`,
    'READY\ngot:130\nafter:130\n',
    0,
  ],
  [
    `${GOT}(trap 'echo in; exit 5' INT; echo READY; sleep .3); echo after:$?`,
    'READY\nin\ngot:5\nafter:5\n',
    0,
  ],
  [
    `${GOT}(trap 'echo in' INT; echo READY; sleep .3; echo more:$?); echo after:$?`,
    'READY\nin\nmore:130\ngot:0\nafter:0\n',
    0,
  ],
  [
    `${GOT}(trap 'echo no' EXIT; echo READY; sleep .3); echo after:$?`,
    'READY\ngot:130\nafter:130\n',
    0,
  ],
  [
    "trap 'echo clean:$?' EXIT; trap 'exit 9' INT; echo READY; sleep .3 | cat; echo no",
    'READY\nclean:9\n',
    9,
  ],
  ["trap 'echo got; exit 5' INT; echo READY; while :; do (sleep .1); done", 'READY\ngot\n', 5],
  ["(trap 'echo in; exit 5' INT; echo READY; sleep .3); echo no", 'READY\nin\n', 'SIGINT'],
  [`(${CLEAN}echo READY; sleep .3); echo no; trap '' INT`, 'READY\n', 'SIGINT'],
  ["trap 'echo got; exit 5' INT; echo READY; while :; do i=1; done", 'READY\ngot\n', 5],
  [
    `${GOT}echo READY; sleep .3; echo READY; sleep .3; echo after`,
    'READY\ngot:130\nREADY\ngot:130\nafter\n',
    0,
  ],
  // In EXIT the action reads 130, and what follows it the status EXIT began with.
  [`${GOT}${POST}exit 7`, 'READY\ngot:130\npost:7\n', 7],
  [`trap 'exit $?' INT; ${POST}exit 7`, 'READY\n', 130],
  [`trap 'echo got:$?; exit' INT; ${POST}exit 7`, 'READY\ngot:130\n', 7],
  [`trap 'exit 5' INT; ${POST}exit 7`, 'READY\n', 5],
  [
    "trap '' INT; (echo READY; sleep .1; echo sub) | cat; echo after:$?",
    'READY\nsub\nafter:0\n',
    0,
  ],
];
for (const by of ['terminal', 'process'] as const)
  it.each(SH)(`sh, the key to its ${by}: %s`, async (line, out, end) => {
    expect(await press(line, by, true)).toEqual([out, end]);
  });

it.each([
  [`${GOT}sh -c 'echo READY; sleep .3; echo no'; echo after:$?`, 'READY\ngot:130\nafter:130\n', 0],
  [
    `${GOT}(sh -c 'echo READY; sleep .3; echo no'; echo no); echo after:$?`,
    'READY\ngot:130\nafter:130\n',
    0,
  ],
  [`sh -c 'trap "echo in; exit 6" INT; echo READY; sleep .3'; echo no`, 'READY\nin\n', 'SIGINT'],
  [
    `trap '' INT; sh -c 'trap "echo no" INT; echo READY; sleep .1; echo in'; echo after:$?`,
    'READY\nin\nafter:0\n',
    0,
  ],
] as const)('sh, a nested sh in its terminal: %s', async (line, out, end) => {
  expect(await press(line, 'terminal', true)).toEqual([out, end]);
});

it.each([
  [`${GOT}(echo READY; sleep .3); echo after:$?`, 'READY\nafter:130\n', 0],
  [`${GOT}echo READY; sleep .3 | cat; echo after:$?`, 'READY\nafter:130\n', 0],
  [`${GOT}x=$(echo READY >&2; sleep .3); echo after:$?`, 'READY\ngot:130\nafter:130\n', 0],
  [`(trap 'echo in; exit 5' INT; echo READY; sleep .3); echo after:$?`, 'READY\nin\nafter:5\n', 0],
  [`${GOT}echo READY; for i in 1 2; do sleep .3; echo no; done; echo no`, 'READY\n', 'SIGINT'],
  [`${GOT}echo READY; for i in 1 2; do (sleep .3); done; echo no`, 'READY\n', 'SIGINT'],
  [`${GOT}echo READY; for i in 1 2; do x=$(sleep .1); echo $i; done`, 'READY\ngot:130\n1\n2\n', 0],
  // A ( ) or a stage that dies of the key runs its EXIT: `$?` is of the command before.
  [`(${CLEAN}false; echo READY; sleep .3); echo no`, 'READY\nclean:0\n', 'SIGINT'],
  [`${GOT}(${CLEAN}echo READY; sleep .3); echo after:$?`, 'READY\nclean:0\nafter:130\n', 0],
  [`(trap 'echo clean; exit 7' EXIT; echo READY; sleep .3) || echo no`, 'READY\nclean\n', 'SIGINT'],
  [`(${CLEAN}echo READY; while :; do :; done); echo no`, 'READY\nclean:0\n', 'SIGINT'],
  [`echo a | (${CLEAN}echo READY; sleep .3); echo no`, 'READY\nclean:0\n', 'SIGINT'],
  [`f() { (${CLEAN}echo READY; sleep .3); echo no; }; f; echo no`, 'READY\nclean:0\n', 'SIGINT'],
  [`(${CLEAN}(echo READY; sleep .3); echo no); echo no`, 'READY\nclean:0\n', 'SIGINT'],
  [`${CLEAN}echo READY; sleep .3; echo no`, 'READY\n', 'SIGINT'],
  // A $( ) that dies with its child runs none, unless a ( ) is around it or its own words ran.
  ...[GOT, ''].map(
    (got) =>
      [
        `${got}echo keep > lock; x=$(trap 'echo cap; rm lock' EXIT; echo READY >&2; sleep .3; echo no); echo after:$?:$x; cat lock`,
        `READY\n${got && 'got:130\nafter:130:\nkeep\n'}`,
        got ? 0 : 'SIGINT',
      ] as const,
  ),
  [
    `${GOT}x=$(trap 'echo cap' EXIT; echo READY >&2; (sleep .3)); echo $?:$x`,
    'READY\ngot:130\n130:\n',
    0,
  ],
  [`${GOT}x=$(trap 'echo cap' EXIT; echo in); echo $?:$x`, '0:in cap\n', 0],
  [
    `(x=$(trap 'echo cap >&2' EXIT; echo READY >&2; sleep .3); echo no); echo no`,
    'READY\ncap\n',
    'SIGINT',
  ],
  [
    `x=$(trap 'echo cap >&2' EXIT; echo READY >&2; while :; do :; done); echo no`,
    'READY\ncap\n',
    'SIGINT',
  ],
  // A program that handles the key: the ( ) or $( ) that waited for it goes on, whatever its status.
  ...[0, 3].map(
    (code) =>
      [
        `(${CLEAN}${HANDLES(code)}; echo in:$?); echo after:$?`,
        `READY\nin:${code}\nclean:0\nafter:0\n`,
        0,
      ] as const,
  ),
  [`(${CLEAN}(${HANDLES(3)}); echo in:$?); echo after`, 'READY\nin:3\nclean:0\nafter\n', 0],
  [`${GOT}x=$(${HANDLES(3)}; echo in:$?); echo after:$?:$x`, 'READY\ngot:0\nafter:0:in:3\n', 0],
  [`(${CLEAN}true; sh -c 'echo READY; sleep .3'; echo no); echo no`, 'READY\nclean:0\n', 'SIGINT'],
  // Its own words alone: the key is the shell's.
  [
    `trap 'echo got; n=1' INT; n=0; echo READY; while [ $n = 0 ]; do :; done; echo $?:$n`,
    'READY\ngot\n0:1\n',
    0,
  ],
] as const)('a typed bash line: %s', async (line, out, end) => {
  expect(await press(line, 'terminal', false)).toEqual([out, end]);
});

/** A key while a shell reads its command's words. `bash -c` runs the EXIT a typed line skips. */
const WORDS = '$(echo READY >&2; sleep .3; echo no)';
const LOCKED = '$(trap "echo cap >&2; rm lock" EXIT; echo READY >&2; sleep .3; echo no)';
const KEPT = 'echo after:$?; cat f; [ -f lock ]; echo $?';
it.each([
  [
    `${GOT}echo SAFE > f; echo > lock; echo a | grep "${LOCKED}" > f; ${KEPT}`,
    ['READY\nafter:130\nSAFE\n0\n', 0],
    ['READY\ncap\ngot:130\nafter:130\nSAFE\n1\n', 0],
  ],
  [
    `${GOT}echo SAFE > f; echo > lock; { echo a; } | echo "${LOCKED}" "$(echo no >&2)" > f; ${KEPT}`,
    ['READY\nafter:130\nSAFE\n0\n', 0],
    ['READY\ncap\ngot:130\nafter:130\nSAFE\n1\n', 0],
  ],
  [
    `${GOT}echo SAFE > f; echo > lock; echo a | x=${LOCKED}; ${KEPT}`,
    ['READY\nafter:130\nSAFE\n0\n', 0],
    ['READY\ncap\ngot:130\nafter:130\nSAFE\n1\n', 0],
  ],
  [
    `${GOT}echo SAFE > f; echo > lock; echo a | { echo "${LOCKED}" > f; echo no; }; ${KEPT}`,
    ['READY\ncap\nafter:130\nSAFE\n1\n', 0],
    ['READY\ncap\ngot:130\nafter:130\nSAFE\n1\n', 0],
  ],
  // Its own redirect goes on: the shell has an action.
  [
    `${GOT}echo SAFE > f; echo > lock; echo "${LOCKED}" > f; ${KEPT}`,
    ['READY\ngot:0\nafter:0\n\n0\n', 0],
    ['READY\ncap\ngot:0\nafter:0\n\n1\n', 0],
  ],
  [
    `${GOT}echo SAFE > f; echo > lock; echo b > "${LOCKED}f"; ${KEPT}`,
    ['READY\ngot:0\nafter:0\nb\n0\n', 0],
    ['READY\ncap\ngot:0\nafter:0\nb\n1\n', 0],
  ],
  // A program or a ( ) reads its redirects in its own process: that dies, and opens no more.
  ...['>', '>>'].map(
    (op) =>
      [
        `${GOT}echo b > s; echo SAFE > f; echo > lock; cat s ${op} "${LOCKED}f" 2> s; cat s; ${KEPT}`,
        ['READY\nb\nafter:0\nSAFE\n0\n', 0],
        ['READY\ncap\ngot:130\nb\nafter:0\nSAFE\n1\n', 0],
      ] as const,
  ),
  [
    `${GOT}echo SAFE > f; echo > lock; (echo no >&2; echo b) > "${LOCKED}f"; ${KEPT}`,
    ['READY\ncap\nafter:130\nSAFE\n1\n', 0],
    ['READY\ncap\ngot:130\nafter:130\nSAFE\n1\n', 0],
  ],
  [
    `x=$(trap 'echo out >&2' EXIT; cat > "${WORDS}f"; echo no >&2); echo no`,
    ['READY\n', 'SIGINT'],
    ['READY\nout\n', 'SIGINT'],
  ],
  [
    `(set -e; (echo no >&2) > "${WORDS}f"; echo no); echo no`,
    ['READY\n', 'SIGINT'],
    ['READY\n', 'SIGINT'],
  ],
  [
    `${GOT}echo > lock; x=${LOCKED}; echo after:$?; [ -f lock ]; echo $?`,
    ['READY\ngot:130\nafter:130\n0\n', 0],
    ['READY\ncap\ngot:130\nafter:130\n1\n', 0],
  ],
  // Without an action it dies, whatever the program made of the key.
  ...[`echo ran:${WORDS}`, `echo ran:$(${HANDLES(3)})`, `x=$(${HANDLES(0)})`].flatMap((words) =>
    [words, `(${words}; echo no)`, `echo a | { ${words}; echo no; }`].map(
      (line) => [`${line}; echo no`, ['READY\n', 'SIGINT'], ['READY\n', 'SIGINT']] as const,
    ),
  ),
  [`echo a | cat > "${WORDS}f"; echo no`, ['READY\n', 'SIGINT'], ['READY\n', 'SIGINT']],
] as const)('a key in the words of a command: %s', async (line, typed, last) => {
  expect(await press(line, 'terminal', false)).toEqual(typed);
  expect(await press(line, 'terminal', false, 20, true)).toEqual(last);
});

/** The words of what runs a list, `for`, a call, `{ } >`: the action comes before the first command. */
const LIST = '$(echo a b; echo READY >&2; sleep .3)';
const DIES = "echo SAFE > a; trap 'cat a; exit 5' INT; ";
const BODIES: readonly (readonly [string, string, string, number])[] = [
  [`${DIES}for f in ${LIST}; do rm $f; done`, 'SAFE\n', 'SAFE\n', 5],
  [`${DIES}f() { rm $1; }; f ${LIST}`, 'SAFE\n', 'SAFE\n', 5],
  [`${DIES}f() { rm a; }; X=${LIST} f`, 'SAFE\n', 'SAFE\n', 5],
  [`${DIES}case ${LIST} in *) rm a ;; esac`, 'SAFE\n', 'SAFE\n', 5],
  [`${DIES}eval "rm ${LIST}"`, 'SAFE\n', 'SAFE\n', 5],
  [`${DIES}{ rm a; cat f; } > "${WORDS}f"; echo no`, '', '', 5],
  // Once, with the status of the words in bash; an action that returns gives back the one before it.
  [`${GOT}for f in ${LIST}; do echo $f:$?; done`, 'got:130\na:130\nb:0\n', 'got:0\na:0\nb:0\n', 0],
  [
    `${GOT}for f in ${LIST}; do false && echo no; echo $f:$?; done`,
    'got:130\na:1\nb:1\n',
    'got:0\na:1\nb:1\n',
    0,
  ],
  [
    `${GOT}for f in ${LIST}; do true || echo no; echo $f:$?; done`,
    'got:130\na:0\nb:0\n',
    'got:0\na:0\nb:0\n',
    0,
  ],
];
it.each(BODIES)('a key in the words around a list: %s', async (line, bash, dash, end) => {
  expect(await press(line, 'terminal', false)).toEqual([`READY\n${bash}`, end]);
  expect(await press(line, 'terminal', false, 20, true)).toEqual([`READY\n${bash}`, end]);
  for (const by of ['terminal', 'process'] as const)
    expect(await press(line, by, true)).toEqual([`READY\n${dash}`, end]);
});

it('a key between two commands of a nested sh', async () => {
  const line = `sh -c 'trap "echo in; exit 6" INT; (echo READY; sleep .3)'; echo no`;
  expect(await press(line, 'terminal', true, 0)).toEqual(['READY\nin\n', 'SIGINT']);
});

/**
 * A key while the shell itself, or what it `exec`s, reads the terminal: `: 1` is entered before it,
 * `: 2` and `^D` 250 ms after it. The last value: did those have to come.
 */
async function reading(line: string, sh: boolean, last = false) {
  const none = (): void => {};
  const terminal = new TerminalLineDiscipline({ echo: none, signal: none, refuse: none });
  const type = (text: string): void => void terminal.write(new TextEncoder().encode(text), none);
  type(': 1\r');
  let ended = '';
  const end = setTimeout(() => {
    ended = '^D';
    type(': 2\r\x04');
  }, 250);
  const result = await press(line, 'terminal', sh, 20, last, terminal);
  clearTimeout(end);
  return [...result, ended];
}
const AFTER = 'echo "after:$?[$x]"';
const HERE = 'cat <<< "v$(</dev/stdin)"';
const READS = ['x=$(. /dev/stdin)', 'x=$(eval ". /dev/stdin")', 'x=$(exec cat)', '(exec cat > o)'];
const BASH_READS = [
  'x=$(</dev/stdin)',
  'echo b > "f$(</dev/stdin)"',
  '(x=$(</dev/stdin); echo no)',
  HERE,
];
type Read = readonly [line: string, typed: unknown[], last: unknown[], sh: unknown[] | null];
const dies = ['READY\n', 'SIGINT', ''];
const got = (x = '', ended = ''): unknown[] => [`READY\ngot:130\nafter:130[${x}]\n`, 0, ended];
const goes = (x: string, action = ''): unknown[] => [`READY\n${action}after:0[${x}]\n`, 0, '^D'];
const unread = ['READY\nafter:130[]\n', 0, ''];
const acts = "trap 'echo got; exit 5' INT; echo READY; ";
const ignores = "trap '' INT; echo READY; ";
const both = ': 1\n: 2';
const READING: readonly Read[] = [
  ...READS.map((line): Read => [`echo READY; ${line}; echo no`, dies, dies, dies]),
  ...BASH_READS.map((line): Read => [`echo READY; ${line}; echo no`, dies, dies, null]),
  ...READS.slice(0, 2).map(
    (line): Read => [`${GOT}echo READY; ${line}; ${AFTER}`, got(), got(), got()],
  ),
  [`${GOT}echo READY; x=$(exec cat); ${AFTER}`, got(': 1'), got(': 1'), got(': 1')],
  [`${GOT}echo READY; (. /dev/stdin); ${AFTER}`, unread, got(), got()],
  [`${GOT}echo READY; (trap 'echo no' EXIT; exec cat > o); ${AFTER}`, unread, got(), got()],
  [`${GOT}echo READY; ${HERE}; ${AFTER}`, unread, got(), null],
  // An interactive bash leaves what still holds the pipe, `bash -c` waits for it.
  ['echo READY; x=$(sleep .5 & wait); echo no', dies, ['READY\n', 'SIGINT', '^D'], null],
  [`${GOT}echo READY; x=$(sleep .5 & wait); ${AFTER}`, got(), got('', '^D'), null],
  // bash reads `$(<f)` itself: with an action it reads on.
  [
    `${GOT}echo READY; x=$(</dev/stdin); ${AFTER}`,
    goes(both, 'got:0\n'),
    goes(both, 'got:0\n'),
    null,
  ],
  // bash acts while `.` reads, dash after it.
  [
    `${acts}. /dev/stdin; echo no`,
    ['READY\ngot\n', 5, ''],
    ['READY\ngot\n', 5, ''],
    ['READY\ngot\n', 5, '^D'],
  ],
  [
    `${GOT}echo READY; . /dev/stdin; ${AFTER}`,
    goes('', 'got:0\n'),
    goes('', 'got:0\n'),
    goes('', 'got:0\n'),
  ],
  [`${ignores}x=$(</dev/stdin); ${AFTER}`, goes(both), goes(both), null],
  [`${ignores}x=$(. /dev/stdin); ${AFTER}`, goes(''), goes(''), goes('')],
  [`${ignores}x=$(exec cat); ${AFTER}`, goes(both), goes(both), goes(both)],
];
it.each(READING)('a key while the shell reads: %s', async (line, typed, last, sh) => {
  expect(await reading(line, false)).toEqual(typed);
  expect(await reading(line, false, true)).toEqual(last);
  if (sh) expect(await reading(line, true)).toEqual(sh);
});
