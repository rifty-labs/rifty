// Records GNU coreutils `head` / `tail` and bash's `echo` over the generated argument forms:
// exit status, stdout (latin1: one char a byte; a long one as its two ends and length), stderr.
// stdin is the file `f`. On Linux:
// `node capture.mjs > linux.json`. The tools' versions are in the file; Ubuntu 26.04's own `head`
// is uutils, its GNU one `gnuhead` (HEAD=gnuhead TAIL=gnutail).
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TOOLS = { head: process.env.HEAD ?? 'head', tail: process.env.TAIL ?? 'tail' };
const lines = (n) => Array.from({ length: n }, (_, i) => `${i + 1}\n`).join('');
/** latin1 texts. */
const files = {
  f: lines(15),
  open: 'a\nb\nc',
  bytes: '\xef\xbb\xbfh\xff\r\n\0z\n\n\xc3',
  long: lines(1100),
  empty: '',
};

const words = (text) => text.split('|').map((form) => (form === '' ? [] : form.split(' ')));
const both = [
  // The old count form: digits, then letters; its place and what follows it.
  ...['5', '05', '0', '5c', '5b', '5k', '5m', '5l', '5q', '5v', '5qc', '5cl', '5lc', '5ck', '5x']
    .concat(['5n', '5K', '99999', '1kb'])
    .flatMap((n) => [[`-${n}`], [`-${n}`, 'f'], [`-${n}`, 'f', 'open']]),
  ...words('f -5|-q -5 f|-5 -q f open|-q5 f|-5 -3 f|-5 -n 3 f|-5 -n3|-5 -- f|-5 -- f open|-- -5'),
  ...words('-5 -|-5 - open|-5 --|-3 -- -|-5 nope|-5 dir|-5 dir f|-2 f nope open|+5|+5 f|f +5'),
  ...words('+5 f open|+0 f|+5c f|+5l f|+1b long|+ f|+c f|+5x f|+5 -- f|-n 2 +5 f|-l f|-b long'),
  // -n / -c: attached, separate, clustered, repeated, long, abbreviated.
  ...words(
    '-n5 f|-n 5 f|f -n 5|-c5 f|-n-5 f|-n -5 f|-c-5 f|-n+5 f|-n +5 f|-c +5 f|-n+99 f|-n +0 f',
  ),
  ...words('-qn5 f open|-qn 5 f open|-vn2 f|-vc3 f|-qv f open|-vq f|-v|-q|-n3 -n2 f|-n3 -c2 f'),
  ...words(
    '-n +5 -n 3 f|-n 0 f|-n0 nope|-c0 nope|-n -0 f|-c -0 f|-n+1 empty|-1 empty open|-v empty',
  ),
  ...words(
    '--lines=3 f|--lines 3 f|--lin=-3 f|--bytes=+3 f|--quiet f open|--silent f open|--verb f',
  ),
  ...words(
    '--lines=|--bytes|--lines|--ver f|--quiet=1 f|--bogus f|--bogus=1 f|-x f|-qx f|-n|-c|-qc',
  ),
  // More than the file has, a later count over an earlier one, an option newer than 9.7.
  ...words('-n -20 f|-c -20 open|-n -5 -n 3 f|--debug f'),
  // The number.
  ...['1k', '1K', '1kB', '1KiB', '1Ki', '1KD', '1b', '1bB', '2B', '1M', '1G', 'K', 'kB', 'b', 'B']
    .concat(['x', '5x', '1.5', '0x3', '--3', '-', '+', '++5', '-+5', '+-5', '1e2', '99999999999'])
    .flatMap((n) => [
      ['-n', n, 'long'],
      ['-c', n, 'long'],
    ]),
  ['-n', ' 5', 'f'],
  ['-n', '', 'f'],
  ['', 'f'],
  // Bytes stay as they are, a cut character too.
  ...words('-1 bytes|-n2 bytes|-c1 bytes|-c5 bytes|-c-1 bytes|-c+2 bytes|-n-1 bytes|bytes|long'),
  ...words('open open|dir|nope|dir open|f dir open'),
];
const echo = words(
  '---|-|--|----|-x|-x a|-- z|-n-|-nx a|-n a|-ne a|-n -x|-E -x|-nn a|-e -- a|-n -- a|a -n|-e a -e|-5',
).concat([['- a'], ['-e x'], ['---', 'a  b'], ['-n '], [''], ['', '-n'], []]);

const top = mkdtempSync(join(tmpdir(), 'head-tail-'));
const env = { PATH: process.env.PATH, LC_ALL: 'C' };
const run = (command, argv, stdin = 'ignore') => {
  const stdio = [stdin, 'pipe', 'pipe'];
  const r = spawnSync(command, argv, { cwd: top, env, encoding: 'latin1', stdio });
  if (r.error) throw r.error;
  return r;
};
const short = (text) =>
  text.length <= 120 ? text : `${text.slice(0, 20)}…${text.length}…${text.slice(-20)}`;
const version = (tool, args = ['--version']) => run(tool, args).stdout.split('\n')[0];
try {
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(top, name), Buffer.from(body, 'latin1'));
  }
  mkdirSync(join(top, 'dir'));
  const rows = [];
  for (const [command, tool] of Object.entries(TOOLS)) {
    // A diagnostic names the program as it was started.
    const as = (text) => text.replaceAll(tool, command);
    for (const args of both) {
      const stdin = openSync(join(top, 'f'), 'r');
      const r = run(tool, args, stdin);
      closeSync(stdin);
      rows.push([command, args, r.status, short(r.stdout), as(r.stderr)]);
    }
  }
  for (const args of echo) {
    const r = run('bash', ['--norc', '-c', 'echo "$@"', 'bash', ...args]);
    rows.push(['echo', args, r.status, r.stdout, r.stderr]);
  }
  const recorded = [version(TOOLS.head), version(TOOLS.tail), version('bash')];
  if (!recorded[0].includes('GNU') || !recorded[1].includes('GNU')) throw new Error(recorded[0]);
  const row = (r) => `    ${JSON.stringify(r)}`;
  process.stdout.write(
    `{\n  "recorded": ${JSON.stringify(recorded)},\n  "files": ${JSON.stringify(files)},\n` +
      `  "rows": [\n${rows.map(row).join(',\n')}\n  ]\n}\n`,
  );
} finally {
  rmSync(top, { recursive: true, force: true });
}
