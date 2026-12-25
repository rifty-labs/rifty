/**
 * Records GNU coreutils `timeout` for tests/timeout.test.ts:
 * `node capture.mjs /usr/bin/timeout > linux.json` (Ubuntu keeps GNU's as `gnutimeout`).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';

const LINES = [
  // The line itself.
  'timeout',
  'timeout 5',
  'timeout -s',
  'timeout -k',
  'timeout -k 5',
  'timeout -z 5 true',
  'timeout -z --bogus',
  'timeout --bogus 5 true',
  'timeout --verbose=1 5 true',
  'timeout --signal',
  'timeout -k x -z 5 true',
  'timeout x -z',
  'timeout -k -1 5 true',
  'timeout -k 5 -- -1 true',
  'timeout -1 true',
  'timeout -- 5 true',
  'timeout 5 -- echo a',
  'timeout 5 echo -n a',
  'timeout -k0.1 5 true',
  'timeout --kill-after=0.1 5 true',
  'timeout --kill=0.1 5 true',
  'timeout -fvp 5 true',
  'timeout --fore 5 false',
  // Durations.
  ...[
    'abc',
    '1x',
    "''",
    "' 1'",
    "'1 '",
    '.3',
    '1.',
    '.',
    '1e1',
    'inf',
    'infinity',
    'INF',
    'infs',
    'nan',
    '0x1',
    '0x1d',
    '0x1.8',
    '0x',
    '+1',
    '-- -0',
    '1m',
    '1h',
    '1d',
    '1S',
    '1ms',
    '1e',
    '1e400',
    '100d',
  ].map((time) => `timeout ${time} true`),
  'timeout 1e-1 sleep 5',
  'timeout 0.000002d sleep 5',
  'timeout 0 sleep 0.2',
  'timeout 1e-400 sleep 5',
  'timeout 0x1p-2000 sleep 5',
  'timeout 0e5 sleep 0.2',
  'timeout 0.1 sleep 0x0p1024 5',
  'timeout -k 0.1 0 sleep 0.3',
  // Signals.
  ...['FOO', "''", '99', '65', '255', "' 9'"].map((signal) => `timeout -s ${signal} 5 true`),
  // A wait status, too.
  ...['128', '256', '271', '383', '399', '1039', 'SIG9', 'sig15', 'SIG271', '2147483663'].map(
    (n) => `timeout -v -s ${n} 0.1 sleep 0.3`,
  ),
  'timeout -v -s IO 0.1 sleep 5',
  'timeout -s RTMIN+31 5 true',
  'timeout -s RTMAX-31 5 true',
  'timeout -s FOO x',
  'timeout -s FOO --bogus',
  ...[
    'KILL',
    'kill',
    'SIGKILL',
    'sigterm',
    'INT',
    'HUP',
    'USR1',
    'POLL',
    '2',
    '09',
    '137',
    '143',
  ].flatMap((signal) => [
    `timeout -s ${signal} 0.1 sleep 5`,
    `timeout -p -s ${signal} 0.1 sleep 5`,
  ]),
  'timeout -s 0 0.1 sleep 0.3',
  'timeout -s EXIT 0.1 sleep 0.3',
  'timeout -v -s 0 0.1 sleep 0.3',
  'timeout -p -s 0 0.1 sleep 0.3',
  'timeout -s WINCH -k 0.1 0.1 sleep 5',
  'timeout -v -s 0 -k 0.1 0.1 sleep 5',
  'timeout -v 0.1 sleep 5',
  'timeout -v 0.1 /bin/sleep 5',
  'timeout -v -s 2 0.1 sleep 5',
  'timeout -v -s KILL 0.1 sleep 5',
  'timeout -sKILL 0.1 sleep 5',
  'timeout --signal=KILL 0.1 sleep 5',
  'timeout --sig KILL 0.1 sleep 5',
  'timeout --preserve-status 0.1 sleep 5',
  'timeout -k 0 0.1 sleep 5',
  'timeout -k 5 0.1 sleep 5',
  // The command.
  'timeout 5 true',
  'timeout 5 false',
  'timeout 5 nosuch',
  'timeout 5 nosuch -v',
  'timeout 5 ./nosuch',
  'timeout 5 /',
  'timeout 5 .',
  "timeout 5 ''",
  "timeout 5 'a b'",
  'timeout 5 cd /',
  'timeout 5 export A=1',
  'echo hi | timeout 5 cat',
  "timeout 5 sh -c 'exit 9'",
  "A=1 timeout 5 sh -c 'echo $A'",
  "timeout 0.1 sh -c 'sleep 5; echo after'",
  "timeout -p 0.1 sh -c 'sleep 5; echo after'",
  "timeout 5 sh -c 'echo a; echo b >&2; exit 3'",
  'timeout 5 timeout 0.1 sleep 5',
  'timeout 0.1 timeout 5 sleep 5',
  'timeout -p 5 timeout -s INT -p 0.1 sleep 5',
  "timeout 5 env A=2 sh -c 'echo $A'",
  'env timeout 0.1 sleep 5',
  'timeout 0.1 env sleep 5',
  'timeout -v -p 0.1 timeout -v 5 sleep 1',
  'timeout -v -s ALRM 0.1 timeout -v -s KILL 5 sleep 1',
  'echo 5 | xargs timeout -s KILL 0.1 sleep',
  'echo 5 | timeout -p 0.1 xargs sleep',
  // Its place in a line.
  'timeout 0.1 sleep 5; echo "st $?"',
  'timeout 0.1 sleep 5 && echo yes || echo no',
  'timeout 0.1 sleep 5 | cat',
  'timeout -v 0.1 sleep 5 2>&1 | cat',
  'if timeout 0.1 sleep 5; then echo in; else echo out; fi',
];

const [bin] = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), 'timeout-'));
const path = join(dir, 'bin');
try {
  mkdirSync(path);
  symlinkSync(bin, join(path, 'timeout'));
  const rows = LINES.map((line) => {
    const { status, signal, stdout, stderr } = spawnSync('bash', ['--norc', '-c', line], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: `${path}:/usr/bin:/bin`, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10_000,
    });
    // bash execs a lone command: SIGKILL ends timeout itself with its group.
    return [line, status ?? 128 + constants.signals[signal], stdout, stderr];
  });
  const version = spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0];
  process.stdout.write(
    `{\n"version": ${JSON.stringify(version)},\n"rows": [\n${rows.map((row) => JSON.stringify(row)).join(',\n')}\n]\n}\n`,
  );
} finally {
  rmSync(dir, { recursive: true });
}
