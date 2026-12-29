/**
 * The numbers bash keeps itself, typed: `RANDOM` (a seed's own numbers), `SECONDS`, `EPOCHSECONDS`,
 * `UID` and `EUID`, as live bash 5 gives them: output, diagnostics and status.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keepTimers } from '@riftydev/io/internal';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Shell } from '../src/index.ts';

const ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

async function typed(line: string, env: Record<string, string> = {}, guarded = false) {
  const uid = process.getuid!();
  const shell = new Shell({
    cwd: '/',
    env: { ...ENV, ...env },
    uid,
    fileSystem: new MemoryFsSync(),
    // A terminal's: a lone `> file` is written whole.
    ...(guarded ? { mutationGuard: async (_, apply) => apply() } : {}),
  });
  const { stdout, stderr, exitCode } = await shell.run(line);
  return { stdout, stderr, status: exitCode };
}

function bash(line: string, env: Record<string, string> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-bash-variables-'));
  try {
    const run = spawnSync('bash', ['-c', line], {
      ...{ cwd, input: '', encoding: 'utf8' },
      env: { ...ENV, ...env },
    });
    // In a function `bash -c` of 5.2 calls itself `environment`; a typed line and 5.3 do not.
    const stderr = run.stderr.replace(/^(?:bash|environment): line \d+: /gmu, 'bash: ');
    return { stdout: run.stdout, stderr, status: run.status };
  } finally {
    rmSync(cwd, { recursive: true });
  }
}

afterEach(() => {
  vi.useRealTimers();
});

const SEEDED = [
  'echo $RANDOM $RANDOM $RANDOM',
  'echo $((RANDOM % 6 + 1)) $(( $RANDOM % 6 )) $((RANDOM))',
  ...['${RANDOM:0:2}', '${RANDOM#1}', '${RANDOM/1/x}', '${#RANDOM}'].map((word) => `echo ${word}`),
  'echo ${RANDOM:-x} ${RANDOM:+y} ${RANDOM-x} ${RANDOM:=3}',
  'echo "$RANDOM$RANDOM" {a,b}$RANDOM',
  'x=abcdef; echo ${x:RANDOM%2} ${x:0:RANDOM%5}',
  'for i in 1 2 3; do echo $RANDOM; done',
  'for ((i = 0; i < 3; i++)); do echo $((RANDOM % 10)); done',
  'a=$RANDOM; b=$RANDOM; echo $a $b; c=$RANDOM true; echo $RANDOM',
  '(RANDOM=42; echo $RANDOM); echo $RANDOM',
  'x=$(echo $RANDOM); (echo $RANDOM; :) > /dev/null; echo $RANDOM',
  '{ echo $RANDOM; } 2> /dev/null; echo $RANDOM',
  'echo x > f$RANDOM; ls; echo $RANDOM',
  ': $((RANDOM = 7)); echo $RANDOM; echo $((RANDOM += 1)) $RANDOM $((RANDOM++)) $RANDOM',
  'x=RANDOM; echo $((x)) $((x))',
  'RANDOM=5 env | grep ^RANDOM=',
  'x=$RANDOM env > f; grep ^x= f; y=$RANDOM z=$RANDOM cat < f | grep ^x; echo $RANDOM',
  'x=$((RANDOM = 7)) cat < /dev/null; echo $RANDOM',
  'export RANDOM; env | grep ^RANDOM=; echo $RANDOM',
  'export RANDOM=7; env | grep ^RANDOM=; echo $RANDOM',
  'read RANDOM <<< 7; echo $RANDOM',
  'for RANDOM in 1 2; do echo $RANDOM; done',
  'RANDOM+=1; echo $RANDOM',
  '[ -v RANDOM ]; echo $? $RANDOM',
  'case $RANDOM in 17772) echo same;; esac; echo $RANDOM',
  'unset RANDOM; echo "[$RANDOM]" $((RANDOM)); RANDOM=5; echo $RANDOM $RANDOM',
  '(unset RANDOM; RANDOM=5; echo $RANDOM); echo $RANDOM',
  'set -a; RANDOM=7; env | grep ^RANDOM=; echo $RANDOM',
  'f() { local RANDOM=1; echo $RANDOM $RANDOM; }; f; RANDOM=1; echo $RANDOM',
  'f() { local RANDOM; echo "[${RANDOM-u}]"; RANDOM=1; echo $RANDOM; }; f; RANDOM=1; echo $RANDOM',
  'f() { echo $RANDOM; RANDOM=2; echo $RANDOM; }; RANDOM=1 f; RANDOM=1; f',
  'f() { local RANDOM=5; g; }; g() { unset RANDOM; RANDOM=1; echo $RANDOM; }; f; echo $RANDOM',
  'f() { echo $RANDOM; }; f; eval f; f; (f) > /dev/null; f',
  "PS4='+$RANDOM '; set -x; echo a; echo $RANDOM; RANDOM=1; echo $RANDOM",
];
const SEEDS = ['0', '-5', 'abc', '""', '2+3', '0x10', '010', "' 42 '", '2147483647', '4294967296'];

const REST = [
  ...SEEDS.map((seed) => `RANDOM=${seed}; echo $RANDOM $RANDOM $RANDOM`),
  'echo $((RANDOM < 32768)) ${RANDOM:+set}',
  'RANDOM=42; a=$RANDOM; RANDOM=42; b=$(echo $RANDOM); [ $a = $b ]; echo $?',
  'UID=3; echo after',
  'echo a; UID=3 || echo b; echo c',
  'UID+=3; echo after',
  'x=1 EUID=3 y=2; echo after',
  'PPID=3; echo after',
  'UID=3 true; echo after $?',
  'x=1 UID=3 y=2 env | grep "^x="; x=1 UID=3 y=2 env | grep "^y="',
  'export UID=3 z=1; echo after $? $z',
  'export UID; echo $?; env | grep -c ^UID=',
  'export UID=3 z=1; env | grep "^UID="; echo $UID',
  'UID=$(echo ran > f) x=$(echo > g) true; ls',
  'set -e; export UID=3; echo after',
  'set -e; unset UID || echo b; echo after',
  'unset x UID y; echo after $?',
  'unset PPID EUID; echo after $?',
  ': $((UID = 3)); echo after',
  '((UID = 3)); echo after $?',
  'if ((UID++)); then echo y; else echo n; fi',
  'for UID in 1 2; do echo $UID; done; echo after $?',
  'for ((UID = 0; UID < 1; UID++)); do echo in; done; echo after $?',
  '(UID=3; echo in); echo after $?',
  'x=$(UID=3; echo in); echo "after $? $x"',
  'read x UID y <<< "a 3 b" || echo "$x [$y]"',
  'echo $UID $EUID $((UID)) $((EUID + 1)); [ "$UID" = "$EUID" ]; echo $?',
  'if (( EUID != 0 )); then echo no; fi; (( ${EUID:-0} == 0 )); echo $?',
  ': ${UID:=3} ${UID:?no}; echo $?',
  'f() { local UID; echo "$?"; local a=1 UID=5 b=2; echo "$? $a $b"; local PPID=5; }; f; echo $?',
  'f() { echo in; }; UID=5 f; echo $?; f() { for UID in 1; do :; done; echo $?; }; f; f() { UID=3; echo no; }; f; echo $?',
  'f() { local EPOCHSECONDS=5; echo $EPOCHSECONDS; }; f; [ $EPOCHSECONDS -gt 100 ]; echo $?',
  'set -x; RANDOM=1+1; : $RANDOM; for UID in 1 2; do echo $UID; done; UID=3; echo no',
  'PS4="[\\$x] "; set -x; x=1; x=2; y=$x',
];

// Recorded on bash 5.2.37 and 5.3: live, a second can pass in between.
const COUNTED = [
  ['f() { local SECONDS=5; echo $SECONDS; }; SECONDS=100; f; echo $SECONDS', '5\n100\n'],
  [
    'f() { local SECONDS; echo "[${SECONDS-u}]"; SECONDS=7; echo $SECONDS; }; SECONDS=100; f; echo $SECONDS',
    '[u]\n7\n100\n',
  ],
  [
    'f() { echo $SECONDS; SECONDS=9; echo $SECONDS; }; SECONDS=100; SECONDS=5 f; echo $SECONDS',
    '5\n9\n100\n',
  ],
  [
    'f() { unset SECONDS; echo $SECONDS; SECONDS=3; }; SECONDS=100; SECONDS=5 f; echo $SECONDS',
    '100\n3\n',
  ],
  ['f() { unset SECONDS; echo "[$SECONDS]"; }; SECONDS=100; f; echo "[$SECONDS]"', '[]\n[]\n'],
  [
    'f() { local SECONDS=5; g; echo $SECONDS; }; g() { unset SECONDS; echo $SECONDS; }; SECONDS=100; f',
    '100\n100\n',
  ],
  [
    'f() { local SECONDS=5; unset SECONDS; echo "[$SECONDS]"; }; SECONDS=100; f; echo $SECONDS',
    '[]\n100\n',
  ],
  ["SECONDS=100; SECONDS=5 eval 'echo $SECONDS; SECONDS=6'; echo $SECONDS", '5\n100\n'],
  [
    'f() { local SECONDS+=3; echo $SECONDS; (SECONDS=50; echo $SECONDS); }; SECONDS=100; f; echo $SECONDS',
    '3\n50\n100\n',
  ],
  [
    'f() { [ -v SECONDS ]; echo $?; local SECONDS; [ -v SECONDS ]; echo $?; }; f; [ -v SECONDS ]; echo $?',
    '0\n1\n0\n',
  ],
  ['SECONDS=0; f() { local t=$SECONDS; echo $((SECONDS - t)); }; f', '0\n'],
  ["PS4='+$SECONDS '; SECONDS=5; set -x; f() { echo $SECONDS; }; { f; } 2> /dev/null", '5\n'],
  ['SECONDS=0; echo $SECONDS', '0\n'],
  ['SECONDS=70; echo ${SECONDS}s $((SECONDS / 60))m ${#SECONDS}', '70s 1m 2\n'],
  ['SECONDS=abc; echo $SECONDS', '0\n'],
  ['SECONDS=""; echo $SECONDS', '0\n'],
  ['SECONDS=-3; echo $SECONDS', '-3\n'],
  ['SECONDS=2+3; echo $SECONDS', '0\n'],
  ['SECONDS=0x10; echo $SECONDS', '0\n'],
  ['SECONDS=010; echo $SECONDS', '10\n'],
  ["SECONDS=' 7 '; echo $SECONDS", '7\n'],
  ['SECONDS=+5; echo $SECONDS', '5\n'],
  ['SECONDS=1.5; echo $SECONDS', '0\n'],
  ['SECONDS=5x; echo $SECONDS', '0\n'],
  ['SECONDS=9223372036854775808; echo $SECONDS', '0\n'],
  ['SECONDS=7; (echo $SECONDS; SECONDS=9; echo $SECONDS); echo $SECONDS', '7\n9\n7\n'],
  ['SECONDS=7; echo $((SECONDS += 3)) $SECONDS $((SECONDS++)) $SECONDS', '10 10 10 11\n'],
  ['SECONDS=7; SECONDS=1 true; echo $SECONDS', '7\n'],
  ['SECONDS=7; x=$SECONDS; SECONDS+=5; echo $SECONDS', '12\n'],
  ['SECONDS=010; echo $SECONDS; SECONDS+=5; echo $SECONDS', '10\n15\n'],
  ['((SECONDS = 7)); SECONDS+=5; echo $SECONDS', '12\n'],
  ['SECONDS=7; SECONDS=1 true; SECONDS+=5; echo $SECONDS', '12\n'],
  ['SECONDS=7; export SECONDS; env | grep ^SECONDS=', 'SECONDS=7\n'],
  ['SECONDS=3; read SECONDS <<< 8; echo $SECONDS', '8\n'],
  ['unset SECONDS; echo "[$SECONDS]"; SECONDS=5; echo $SECONDS', '[]\n5\n'],
  ['EPOCHSECONDS=5; echo $? $((EPOCHSECONDS > 1000)) ${#EPOCHSECONDS}', '0 1 10\n'],
  ['unset EPOCHSECONDS; echo "[$EPOCHSECONDS]"; EPOCHSECONDS=5; echo $EPOCHSECONDS', '[]\n5\n'],
] as const;

describe('the numbers bash keeps itself, as live bash 5', () => {
  it.each([...SEEDED.map((line) => `RANDOM=42; ${line}`), ...REST])('%s', async (line) => {
    expect(await typed(line)).toEqual(bash(line));
  });

  it.each(COUNTED)('%s', async (line, stdout) => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    expect(await typed(line)).toEqual({ stdout, stderr: '', status: 0 });
  });

  it('a here-document read for a lone `> file` takes no number of the shell', async () => {
    const line = 'RANDOM=42; cat > f <<X\n$RANDOM\nX\necho $RANDOM; echo $RANDOM > f; cat f';
    expect(await typed(line, {}, true)).toEqual(bash(line));
  });

  it('a host that names no account: `UID` is an ordinary variable', async () => {
    const shell = new Shell({ cwd: '/', env: ENV, fileSystem: new MemoryFsSync() });
    expect(await shell.run('echo "[$UID]"; UID=3; echo $UID')).toMatchObject({
      stdout: '[]\n3\n',
      stderr: '',
    });
  });

  it('what is inherited: SECONDS goes on, UID stays, the others do not', async () => {
    const env = { SECONDS: '100', UID: '77', EUID: '9', RANDOM: '5', EPOCHSECONDS: '3' };
    const line =
      'echo $((SECONDS >= 100 && SECONDS < 200)) $UID $EUID $((EPOCHSECONDS > 1000)); env | grep -c ^RANDOM=5; UID=3; echo no';
    expect(await typed(line, env)).toEqual(bash(line, env));
  });

  // Measured on bash 5.3 with `sleep 1.1`: 1 and 8, `env` keeps the number of the `export`.
  it('SECONDS counts the changes of the second, across lines', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 10_900 });
    const shell = new Shell({ cwd: '/', env: ENV, fileSystem: new MemoryFsSync() });
    await shell.run('start=$SECONDS');
    vi.setSystemTime(11_100);
    expect((await shell.run('echo $SECONDS $((SECONDS - start)) $EPOCHSECONDS')).stdout).toBe(
      '1 1 11\n',
    );
    await shell.run('SECONDS=7; export SECONDS');
    vi.setSystemTime(12_500);
    const out = await shell.run('env | grep ^SECONDS=; echo $SECONDS; env | grep ^SECONDS=');
    expect(out.stdout).toBe('SECONDS=7\n8\nSECONDS=7\n');
  });

  it('a seed of a number this shell does not keep is refused, not 0', async () => {
    await expect(typed('RANDOM=SRANDOM')).rejects.toThrow('shell.special-parameter');
  });

  it('no seed: other numbers each time, in a subshell too', async () => {
    const { stdout } = await typed('for i in 1 2 3 4; do echo $RANDOM $(echo $RANDOM); done');
    expect(new Set(stdout.trim().split(/\s/u)).size).toBeGreaterThan(4);
  });

  it('a program started with them (`env`) has them as given', async () => {
    const env = { SECONDS: '100', UID: '77', RANDOM: '5', EPOCHSECONDS: '3' };
    const files = new MemoryFsSync();
    const shell = new Shell({ cwd: '/', env, uid: 1000, program: true, fileSystem: files });
    expect((await shell.run('env')).stdout).toBe('SECONDS=100\nUID=77\nRANDOM=5\nEPOCHSECONDS=3\n');
  });

  it('sh has none of them, as dash', async () => {
    const { stdout } = await new Shell({
      cwd: '/',
      env: ENV,
      uid: 1000,
      shName: 'sh',
      fileSystem: new MemoryFsSync(),
    }).run('echo "[$RANDOM$SECONDS$UID$EPOCHSECONDS]" $((RANDOM)); UID=3; echo $UID');
    expect(stdout).toBe('[] 0\n3\n');
  });
});

it("SECONDS and EPOCHSECONDS are the machine's under a program's fake clock", async () => {
  const { now } = Date;
  const { setTimeout, clearTimeout, setInterval, clearInterval } = globalThis;
  keepTimers({ setTimeout, clearTimeout, setInterval, clearInterval, dateNow: now });
  Date.now = () => 0;
  try {
    const line = 'echo $((EPOCHSECONDS > 1700000000)) $((SECONDS < 50))';
    expect(await typed(line)).toEqual({ stdout: '1 1\n', stderr: '', status: 0 });
  } finally {
    Date.now = now;
    keepTimers(undefined);
  }
});

describe('an inherited PWD and OLDPWD: as live bash', () => {
  const dirs = 'pwd; echo "[$PWD][$OLDPWD]"; env | grep ^PWD=; env | grep ^OLDPWD=';
  it.each([
    { PWD: '/not-the-cwd' },
    { PWD: 'relative' },
    { PWD: '/usr' },
    { PWD: '/usr/' },
    { PWD: '/usr/.' },
    { PWD: '/usr/bin/..' },
    { OLDPWD: '/not-present' },
    { OLDPWD: 'relative' },
    { OLDPWD: '/usr/bin' },
    { PWD: '/usr', OLDPWD: '' },
  ] as Record<string, string>[])('%j', async (env) => {
    for (const line of [dirs, `cd bin; ${dirs}`]) {
      const fileSystem = new MemoryFsSync();
      fileSystem.mkdirSync('/usr/bin', { recursive: true });
      const shell = new Shell({ cwd: '/usr', env: { ...ENV, ...env }, fileSystem });
      const live = spawnSync('bash', ['-c', line], {
        ...{ cwd: '/usr', encoding: 'utf8' },
        env: { ...ENV, ...env },
      });
      expect((await shell.run(line)).stdout, line).toBe(live.stdout);
    }
  });
});
