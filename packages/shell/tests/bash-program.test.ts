import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { createShellChildCommands } from '../src/child-commands.ts';
import { Shell } from '../src/index.ts';

const env = { PATH: '/usr/bin:/bin', HOME: '/home/u' };

function machine(files: Record<string, string> = {}) {
  const fileSystem = new MemoryFsSync();
  fileSystem.loadFixture({ '/work/keep': '', ...files });
  return { cwd: '/work', env, fileSystem };
}

async function child(argv: string[], file = 'bash', files = {}, extraEnv = {}) {
  const { cwd, fileSystem } = machine(files);
  const commands = createShellChildCommands({
    fileSystem: () => fileSystem,
    uid: process.getuid?.(),
  });
  const at = { cwd, env: { ...env, ...extraEnv }, programs: ['node'] };
  const found = commands.lookup(file, argv, at);
  if (found.kind !== 'program') throw new Error(JSON.stringify(found));
  let stdout = '';
  let stderr = '';
  const exit = await found.run({
    ...at,
    stdout: {
      write: (b) => {
        stdout += Buffer.from(b).toString();
      },
    },
    stderr: {
      write: (b) => {
        stderr += Buffer.from(b).toString();
      },
    },
    spawn: async (name, args, found, io) => {
      if (name !== 'node' || found.kind !== 'machine') throw new Error(`unexpected child ${name}`);
      const result = spawnSync(process.execPath, args, {
        env: io.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      io.stdout.write(result.stdout);
      io.stderr.write(result.stderr);
      if (result.signal) return { signal: result.signal, code: null };
      return { signal: null, code: result.status! };
    },
  });
  return { stdout, stderr, status: exit.code, signal: exit.signal, fileSystem };
}

const cases = [
  ['-c', 'printf "<%s>" "$0" "$BASH" "${BASH_SOURCE[0]-absent}" "$@"', 'agent', '', 'a b'],
  ['-c', 'echo "$0:$BASH"; f() { echo "${BASH_SOURCE[0]}"; }; f'],
  ['-c', 'set -euo pipefail; false | true; echo late'],
  ['-eux', '-o', 'pipefail', '-c', 'echo "$1"; false; echo late', 'cmd', 'a b'],
  ['-c', 'x=Ab; echo ${x,,} {1..3}; cat <<< "$x"'],
  ['-c', String.raw`printf '<%s>' $'' $' \n\t' $'foo\'s\\' $'\x41\101\u03bb' $'a\0b'x`],
  ['-c', String.raw`printf '<%s>' $'\a\b\e\E\f\r\v\?\q\cA' "$'x'" "$(echo $'a b')"`],
  ['-c', 'printf "<%s>" "${missing:-$\'hello\\tworld\'}"'],
  ['-c', 'echo "$0"; exit 27', ''],
  ['-c', 'echo early; fi'],
  ['-c', 'echo "$UID:$EUID:$SHLVL:$OPTIND"'],
  ['-c', 'HOSTNAME=a; OSTYPE=b; echo "$HOSTNAME:$OSTYPE"'],
  ['-c', 'cd /nosuch'],
  ['-c', 'touchh'],
  ['--norc', '--noprofile', '--login', '-c', 'echo "$0"'],
  ['-c', 'echo "$unset"', 'cmd'],
  ['-c', 'echo "before"; trap "echo done" EXIT'],
  ['-c', 'echo $((COLUMNS - 2)):$((LINES))'],
  ['-c', `trap '[ -n "$x" ] && echo "$x"; fi' EXIT; x=1`],
  ['-c', 'eval "fi"; [ -v UID ] && echo on'],
  ['-c', "eval 'HOSTNAME=a; echo $HOSTNAME'; printf '%%(%s)\\n' a"],
  ['-c', 'f() { return 0; }; HOSTNAME=a; f; echo "$HOSTNAME"'],
  ['-c'],
];

it.runIf(process.platform === 'linux').each(cases.map((argv) => ({ argv })))(
  'bash argv $argv',
  async ({ argv }) => {
    for (const file of ['bash', '/bin/bash', '/usr/bin/bash']) {
      const oracle = spawnSync(file, argv, {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
      });
      const { stdout, stderr, status } = await child(argv, file);
      expect({ stdout, stderr, status }).toEqual({
        stdout: oracle.stdout,
        stderr: oracle.stderr,
        status: oracle.status,
      });
    }
  },
);

it('bash -lc reads the system and first user profile, keeping their state', async () => {
  const files = {
    '/etc/profile': 'X=sys; echo "${BASH_SOURCE[0]}"',
    '/home/u/.bash_login': 'X+=user; f() { echo "$X:$1"; }',
    '/home/u/.profile': 'declare -A ignored',
  };
  const result = await child(['-lc', 'f "$1"', 'agent', 'ok'], 'bash', files);
  expect(result.stdout).toBe('/etc/profile\nsysuser:ok\n');
  expect(result.status).toBe(0);
});

it.each([
  'if false; then declare -A x; fi',
  'echo "$(mapfile)"',
  'trap cleanup ERR',
  'trap "echo bad" TERM',
  'trap -l',
  'if [ -n "$BASH_VERSION" ]; then declare -A x; fi',
  'echo $((BASH_VERSINFO))',
  'echo "$BASH_VERSINFO"',
  'echo "${BASH_VERSINFO[0]}"',
  '[[ x ]]',
  'x=(a)',
  "trap '[[ -f cmd ]] && echo done' EXIT",
  'eval "[[ x ]]"',
  'printf "%5s" a',
  'printf -v x a',
  'printf -vx a',
  'printf "%(%Y)T" -1',
  'eval -- "[[ x ]]"',
  '[ -v no -o -v PPID ] && echo parent',
  "trap 'HOSTNAME=x' EXIT; echo $HOSTNAME",
  '[ -v PPID ] && echo parent',
  'echo "$BASH_ARGC"',
])('preflights %s before the first profile or line effect', async (text) => {
  const result = await child(['-lc', `echo bad > cmd; ${text}`], 'bash', {
    '/etc/profile': 'echo bad > system',
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Not implemented: shell.');
  expect(result.fileSystem.existsSync('/work/system')).toBe(false);
  expect(result.fileSystem.existsSync('/work/cmd')).toBe(false);
});

it('checks a selected profile before running the system profile', async () => {
  const result = await child(['-lc', 'echo late'], 'bash', {
    '/etc/profile': 'echo early',
    '/home/u/.bash_profile': 'echo bad; shopt -s globstar',
  });
  expect(result.stderr).toContain('shopt');
  expect(result.stdout).toBe('');
});

it('a terminal, env and sh find bash on PATH, without inheriting its dialect or variables', async () => {
  const sh = new Shell(machine());
  const result = await sh.run(
    `echo "<$BASH_VERSION>"; bash -c 'echo "$BASH_VERSION"'; /bin/bash -c 'echo "$BASH"'; env bash -c 'echo {1..3}'; sh -c 'bash -c "echo {a,b}"; echo {a,b}'`,
  );
  expect(result.stdout).toBe('<>\n5.3.9(1)-release\n/bin/bash\n1 2 3\na b\n{a,b}\n');
  expect(result.stderr).toBe('');
});

it('bash -e starts after the profiles', async () => {
  const run = (profile: string) =>
    child(['-lec', 'echo a; false; echo late'], 'bash', { '/home/u/.profile': profile });
  expect(await run('false')).toMatchObject({ stdout: 'a\n', status: 1 });
  expect(await run('set -e; false')).toMatchObject({ stdout: '', status: 1 });
});

it('an assignment that may not have run gives no value', async () => {
  const profile = { '/home/u/.profile': '[ -f init ] || return 0; HOSTNAME=mine' };
  const line = ['-lc', 'echo "${HOSTNAME:+set}"'];
  expect((await child(line, 'bash', profile)).stderr).toContain('HOSTNAME');
  const evaluated = { '/home/u/.profile': "eval 'return 0'; HOSTNAME=mine" };
  expect((await child(line, 'bash', evaluated)).stderr).toContain('HOSTNAME');
  const defined = { '/home/u/.profile': 'f() { return 0; }; HOSTNAME=mine' };
  expect((await child(line, 'bash', defined)).stdout).toBe('set\n');
  const failed = 'export HOSTNAME=a >/no/file; echo "$HOSTNAME"';
  expect((await child(['-c', failed])).stderr).toContain('special-parameter (HOSTNAME)');
});

it('a terminal finds bash as any file on PATH', async () => {
  const own = { '/work/node_modules/.bin/bash': '#!/bin/sh\necho own\n' };
  const at = (files: Record<string, string>, PATH: string) =>
    new Shell({ ...machine(files), env: { ...env, PATH }, execBin: async () => 0 });
  const line = "bash -c 'echo system'";
  expect((await at(own, '/none').run(line)).stdout).toBe('own\n');
  expect((await at({ '/first/bash': '#!/no/such\n' }, '/first:/bin').run(line)).stdout).toBe('');
  const unset = await at({}, '/bin').run(`unset PATH; ${line}`);
  expect([unset.exitCode, unset.stdout]).toEqual([127, '']);
});

it('without a Node executor a file runs nothing', async () => {
  const files = {
    '/work/a': '#!/bin/sh\necho ran\n',
    '/work/n': '#!/usr/bin/node --no-warnings\n',
  };
  const sh = new Shell(machine(files));
  for (const line of ['./a', 'env ./a', './n'])
    expect(await sh.run(line)).toMatchObject({ exitCode: 126, stdout: '' });
});

it.each([[], ['-s'], ['script.sh'], ['-c', 'echo BAD']].map((argv) => ({ argv })))(
  'refuses unsupported bash input $argv',
  async ({ argv }) => {
    const startup = argv[0] === '-c';
    const result = await child(argv, 'bash', {}, startup ? { BASH_ENV: '/env' } : {});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(startup ? 'shell.BASH_ENV' : 'child_process.bash.invocation');
    expect(result.stdout).toBe('');
  },
);

it.runIf(process.platform === 'linux')(
  'bash imports variables and exports the incremented level',
  async () => {
    const imported = {
      HOSTNAME: 'project',
      OSTYPE: 'test-os',
      SHLVL: '6',
      OPTIND: '12',
      UID: 'seed',
      EUID: 'second',
    };
    const argv = ['-c', 'echo "$HOSTNAME:$OSTYPE:$UID:$EUID:$SHLVL:$OPTIND"; env | grep ^SHLVL='];
    const oracle = spawnSync('bash', argv, {
      encoding: 'utf8',
      env: { ...env, ...imported },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const result = await child(argv, 'bash', {}, imported);
    expect(result.stdout).toBe(oracle.stdout);
  },
);

it.each(
  'BASHPID BASH_SUBSHELL BASH_COMMAND BASHOPTS SHELLOPTS HOSTNAME OSTYPE MACHTYPE HOSTTYPE GROUPS DIRSTACK EPOCHREALTIME SRANDOM PPID BASH_ARGV0 BASH_EXECUTION_STRING _'.split(
    ' ',
  ),
)('refuses a missing bash-owned %s before effects', async (name) => {
  const result = await child(['-c', `echo bad; echo "$${name}"`]);
  expect(result.stderr).toContain(name);
  expect(result.stdout).toBe('');
});

it
  .runIf(process.platform === 'linux')
  .each([
    'Z',
    'true; Z',
    'true && Z',
    'Z && true',
    'if true; then Z; fi',
    '{ Z; }',
    '( Z )',
    'echo x | Z',
    'f(){ Z; }; f',
    'trap "echo bye" EXIT; Z',
    'Z >/dev/null',
    'set -e; Z',
    'trap "" EXIT; Z',
    'trap "" INT; Z',
  ])('bash last command signal %s', async (command) => {
  const argv = ['-c', command.replace('Z', 'node -e "process.kill(process.pid,15)"')];
  const oracle = spawnSync('bash', argv, {
    encoding: 'utf8',
    env: { ...env, PATH: `${dirname(process.execPath)}:${env.PATH}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const { status, signal, stdout } = await child(argv);
  expect({ status, signal, stdout }).toEqual({
    status: oracle.status,
    signal: oracle.signal,
    stdout: oracle.stdout,
  });
});
