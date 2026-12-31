import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { createShellChildCommands } from '../src/child-commands.ts';
import { Shell } from '../src/index.ts';
import { type Files, bashAnswer } from './_bash-program-oracle.ts';

const env = { PATH: '/usr/bin:/bin', HOME: '/home/u' };

function machine(files: Record<string, string> = {}) {
  const fileSystem = new MemoryFsSync();
  fileSystem.loadFixture({ '/work/keep': '', ...files });
  return { cwd: '/work', env, fileSystem };
}

async function child(
  argv: string[],
  file = 'bash',
  files = {},
  extraEnv = {},
  watch?: (fileSystem: MemoryFsSync) => void,
) {
  const { cwd, fileSystem } = machine(files);
  watch?.(fileSystem);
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
      const { stdout, stderr, status, signal } = await child(argv, file);
      expect({ stdout, stderr, status, signal }).toEqual(bashAnswer(file, argv, env));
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

it.each([[], ['-s'], ['-c', 'echo BAD']].map((argv) => ({ argv })))(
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
    const oracle = bashAnswer('bash', argv, { ...env, ...imported });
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
  const oracle = bashAnswer('bash', argv, {
    ...env,
    PATH: `${dirname(process.execPath)}:${env.PATH}`,
  });
  const { status, signal, stdout } = await child(argv);
  expect({ status, signal, stdout }).toEqual({
    status: oracle.status,
    signal: oracle.signal,
    stdout: oracle.stdout,
  });
});

/** What the files of `/work` hold after a child run: `null`, none. */
async function inWork(argv: string[], extraEnv: Record<string, string>, files: Files) {
  const given = Object.entries(files).filter(
    (entry): entry is [string, string] => entry[1] !== null,
  );
  const at = Object.fromEntries(given.map(([name, text]) => [`/work/${name}`, text]));
  const { fileSystem, ...result } = await child(argv, 'bash', at, extraEnv);
  const read = (name: string) =>
    fileSystem.existsSync(`/work/${name}`)
      ? Buffer.from(fileSystem.readFileBytesSync(`/work/${name}`)).toString()
      : null;
  return { ...result, files: Object.fromEntries(Object.keys(files).map((n) => [n, read(n)])) };
}

const report = { f: 'old\n' };
/** bash applies `SHELLOPTS` and `BASHOPTS` of its environment, and exports them as it keeps them. */
const inherited: [Record<string, string>, string[], Files?][] = [
  [{ SHELLOPTS: 'pipefail' }, ['-c', 'false | true; echo $?']],
  [{ SHELLOPTS: 'errexit' }, ['-c', 'echo a > f; false; echo published > f'], report],
  [{ SHELLOPTS: 'nounset' }, ['-c', 'echo "<$u>"; echo late']],
  [{ SHELLOPTS: 'noglob' }, ['-c', 'echo *.txt'], { 'a.txt': 'a' }],
  [{ SHELLOPTS: 'xtrace' }, ['-c', 'echo a']],
  [{ SHELLOPTS: 'allexport' }, ['-c', 'x=1; env | grep ^x=']],
  [{ SHELLOPTS: 'errexit:pipefail' }, ['-c', 'false | true; echo published']],
  [{ SHELLOPTS: 'pipefail' }, ['+o', 'pipefail', '-c', 'false | true; echo $?']],
  [{ SHELLOPTS: 'bogus:pipefail' }, ['-c', 'false | true; echo $?', 'name']],
  [{ SHELLOPTS: ':' }, ['-c', 'echo hi']],
  [{ SHELLOPTS: '' }, ['-c', 'echo hi']],
  [{ SHELLOPTS: 'braceexpand:hashall:interactive-comments:nounset' }, ['-c', 'echo "<$u>"']],
  [{ BASHOPTS: 'bogus:checkwinsize:login_shell' }, ['-c', 'echo *.no']],
  [
    { SHELLOPTS: 'pipefail', BASHOPTS: 'cmdhist' },
    ['-c', 'set -u; env | grep ^SHELLOPTS=; env | grep ^BASHOPTS='],
  ],
  [{ SHELLOPTS: 'pipefail' }, ['-c', 'set +o pipefail; bash -c "false | true; echo \\$?"']],
  [
    {},
    [
      '-c',
      'set -o pipefail; export SHELLOPTS; bash -c "false | true; echo \\$?"; export -n SHELLOPTS; bash -c "false | true; echo \\$?"',
    ],
  ],
  [{ SHELLOPTS: 'nounset' }, ['-c', '(set +u; bash -c "echo \\"<\\$u>\\""); bash -c "echo \\$u"']],
  [{}, ['--noprofile', '-lc', 'export BASHOPTS; env | grep ^BASHOPTS=']],
  [{ SHELLOPTS: 'errexit' }, ['./s'], { s: 'false; echo late' }],
  [{ SHELLOPTS: 'bogus' }, ['./s'], { s: 'echo in' }],
  // `privileged`: bash reads no `BASHOPTS`.
  [
    { SHELLOPTS: 'privileged', BASHOPTS: 'nullglob:histappend' },
    ['-c', 'echo *.no; env | grep ^BASHOPTS='],
  ],
  // What an interactive bash exports: nothing here acts on it, a nested bash has it too.
  ...(
    [
      {
        SHELLOPTS: 'braceexpand:emacs:hashall:histexpand:history:interactive-comments:monitor',
        BASHOPTS:
          'checkwinsize:cmdhist:expand_aliases:histappend:interactive_comments:progcomp:promptvars',
      },
      { SHELLOPTS: 'errtrace:functrace:ignoreeof:nolog:notify:pipefail:privileged:vi' },
      {
        BASHOPTS:
          'autocd:cdspell:checkhash:checkjobs:direxpand:dirspell:histreedit:histverify:huponexit:lithist:mailwarn:no_empty_cmd_completion:noexpand_translation:progcomp_alias:varredir_close',
      },
    ] as Record<string, string>[]
  ).map((extra): [Record<string, string>, string[], Files] => [
    extra,
    ['-c', 'echo new > f; bash -c "false | true; echo \\$?; env | grep OPTS= | sort"'],
    report,
  ]),
];
/** `-` and `--` end bash's options, once: after one, the other is the command. */
const terminators: string[][] = [
  ['-c', '--', '-', 'echo unintended > f'],
  ['-c', '-', 'echo intended > f'],
  ['-c', '--', 'echo "<$0>" > f', 'zero'],
  ['-c', '-', '--', 'echo unintended > f'],
  ['-c', '--', '--', 'echo unintended > f'],
  ['-c', 'echo "<$0>" "$@" > f', '--', 'a', 'b'],
  ['-c', '-e', '--', '-', 'echo unintended > f'],
  ['--', '-c', 'echo unintended > f'],
  ['-', '-c', 'echo unintended > f'],
  ['-c', 'echo "<$0>" > f', '-'],
];
it
  .runIf(process.platform === 'linux')
  .each([
    ...inherited.map(([extra, argv, files = {}]) => ({ extra, argv, files })),
    ...terminators.map((argv) => ({ extra: {}, argv, files: report })),
  ])('bash $argv under $extra, as bash', async ({ extra, argv, files }) => {
  const oracle = bashAnswer('bash', argv, { ...env, ...extra }, files);
  expect(await inWork(argv, extra, files)).toEqual(oracle);
});

/** bash's options rifty lacks, `set -o noclobber` among them, refuse before anything runs. */
it.runIf(process.platform === 'linux').each([
  [{ SHELLOPTS: 'noclobber' }, ['-c', 'echo new > f'], 'shell.SHELLOPTS (noclobber)'],
  [{ SHELLOPTS: 'pipefail:noclobber' }, ['-c', 'echo new > f'], 'shell.SHELLOPTS (noclobber)'],
  [{ SHELLOPTS: 'noclobber' }, ['-c', 'bash -c "echo new > f"'], 'shell.SHELLOPTS (noclobber)'],
  [{}, ['-c', 'env SHELLOPTS=noclobber bash -c "echo new > f"'], 'shell.SHELLOPTS (noclobber)'],
  [{ SHELLOPTS: 'noclobber', BASHOPTS: 'nullglob' }, ['-c', 'echo new > f'], 'shell.'],
])('under %j bash %j keeps the file it may not overwrite', async (extra, argv, refusal) => {
  const oracle = bashAnswer('bash', argv, { ...env, ...extra }, report);
  const result = await inWork(argv, extra, report);
  expect(result.files).toEqual(oracle.files);
  expect(result).toMatchObject({ status: 1, stdout: '' });
  expect(result.stderr).toContain(`Not implemented: ${refusal}`);
});

it.each([
  [{ SHELLOPTS: 'posix' }, 'shell.SHELLOPTS (posix)'],
  [{ SHELLOPTS: 'pipefail:verbose' }, 'shell.SHELLOPTS (verbose)'],
  [{ BASHOPTS: 'nullglob' }, 'shell.BASHOPTS (nullglob)'],
  [{ BASHOPTS: 'cmdhist:extglob' }, 'shell.BASHOPTS (extglob)'],
])('refuses inherited %j it lacks before the first effect', async (extra, refusal) => {
  const result = await inWork(['-c', 'echo new > f; echo *.no'], extra, report);
  expect(result).toMatchObject({ status: 1, stdout: '', files: report });
  expect(result.stderr).toContain(`Not implemented: ${refusal}`);
});

/**
 * A login bash runs its profiles, then opens its file: in the directory, by the `PATH` and with the
 * content they left. `HOME` is the run's own directory, so the user's profiles are the row's.
 */
const home = { HOME: '/work' };
const top = 'echo "top <$0> <${BASH_SOURCE[0]}> <$PWD> $#:$*"\n';
const other = 'echo "other <$0> <${BASH_SOURCE[0]}> <$PWD> $#:$*"\n';
const both = { 'build.sh': top, 'other/build.sh': other };
const into = { '.bash_profile': 'cd other\n' };
const empty = { 'other/keep': '' };
const login: [string[], Files][] = [
  [['-l', 'build.sh'], { ...into, ...both }],
  [['--login', 'build.sh'], { ...into, ...both }],
  [['-l', '--', 'build.sh', 'a', 'b'], { ...into, ...both }],
  [['-l', './build.sh'], { ...into, ...both }],
  [['-l', '/work/build.sh'], { ...into, ...both }],
  [['-l', 'build.sh'], { ...into, 'other/build.sh': other }],
  [['-l', 'build.sh'], { ...into, ...empty, 'build.sh': top }],
  [['-l', './build.sh'], { ...into, ...empty, 'build.sh': top }],
  [['-l', 'build.sh'], { ...into, ...empty }],
  [['-l', 'd'], { ...into, 'other/d/keep': '' }],
  [['-l', 'build.sh'], { '.bash_login': 'cd other\n', ...both }],
  [['-l', 'build.sh'], { '.profile': 'cd other\n', ...both }],
  [
    ['-l', 'build.sh'],
    {
      '.bash_profile': 'echo bp; cd other\n',
      '.bash_login': 'cd /\n',
      '.profile': 'cd /\n',
      ...both,
    },
  ],
  [['-l', 'build.sh', 'x', 'y'], { '.bash_profile': 'echo "$0 $#:$*"; cd other\n', ...both }],
  // The file is the profile's.
  [['-l', 'build.sh'], { '.bash_profile': 'echo "echo rewritten" > build.sh\n', 'build.sh': top }],
  [['-l', 'build.sh'], { '.bash_profile': 'rm build.sh\n', 'build.sh': top }],
  [['-l', 'build.sh'], { '.bash_profile': 'echo "echo created" > build.sh\n', 'build.sh': null }],
  // A bare name not in the directory: bash searches the profile's `PATH`.
  [['-l', 'tool'], { '.bash_profile': 'PATH=$HOME/bin:$PATH\n', 'bin/tool': top }],
  [['-l', 'tool'], { '.bash_profile': 'PATH=$HOME/bin:$PATH\n', 'bin/tool': top, tool: other }],
  [['tool'], { '.bash_profile': 'PATH=$HOME/bin:$PATH\n', 'bin/tool': top }],
  // What the profile ends, fails or sets.
  [['-l', 'build.sh'], { '.bash_profile': 'echo in; exit 7\n' }],
  [['-l', 'build.sh'], { '.bash_profile': 'echo a; return 3; cd other\n', ...both }],
  [['-l', 'build.sh'], { '.bash_profile': 'cd /nosuch; nosuchcmd; cd other\n', ...both }],
  [['-l', 'build.sh'], { '.bash_profile': 'exec echo replaced\n', ...both }],
  [
    ['-l', 'build.sh'],
    {
      '.bash_profile': 'set -e; cd other\n',
      'other/build.sh': 'false; echo late\n',
    },
  ],
  [['-l', 'build.sh'], { '.bash_profile': 'set -u; cd other\n', 'other/build.sh': 'echo "$u"\n' }],
  [
    ['-l', 'build.sh'],
    {
      '.bash_profile': 'export ENV=$HOME/e; cd other\n',
      e: 'echo env\n',
      ...both,
    },
  ],
  [['-l', 'build.sh'], { '.bash_profile': 'trap "echo trap" EXIT; cd other\n', ...empty }],
  [
    ['-l', 'build.sh'],
    {
      '.bash_profile': "trap 'echo trap $?' EXIT; cd other\n",
      'other/build.sh': 'exit 4\n',
    },
  ],
  // No syntax: told, nothing of it runs, EXIT does.
  [['-l', 'build.sh'], { '.bash_profile': "trap 'echo trap $?' EXIT\n", 'build.sh': 'fi\n' }],
  // As before: no profile, none read, not a login bash, a line.
  [['-l', 'build.sh'], both],
  [['--noprofile', '-l', 'build.sh'], { ...into, ...both }],
  [['build.sh'], { ...into, ...both }],
  [['-l', 'build.sh'], { '.bash_profile': 'export X=1\n', ...both }],
  [['-lc', 'bash build.sh; echo "$0"', 'zero'], { ...into, ...both }],
  // `#!/bin/bash -l`: the kernel starts `bash -l ./s`.
  [
    ['-c', 'chmod +x s other/s; ./s'],
    {
      ...into,
      s: `#!/bin/bash -l\n${top}`,
      'other/s': `#!/bin/bash -l\n${other}`,
    },
  ],
];
it.runIf(process.platform === 'linux').each(login.map(([argv, files]) => ({ argv, files })))(
  'bash $argv with $files opens the file after the profiles, as bash',
  async ({ argv, files }) => {
    const oracle = bashAnswer('bash', argv, { ...env, ...home }, files);
    expect(await inWork(argv, home, files)).toEqual(oracle);
  },
);

it('a login bash reads its profile, then its file, each once', async () => {
  const files = {
    '/work/.bash_profile': 'cd other\n',
    '/work/build.sh': top,
    '/work/other/build.sh': other,
  };
  const reads = async (argv: string[]) => {
    const read: string[] = [];
    await child(argv, 'bash', files, home, (fileSystem) => {
      const bytes = fileSystem.readFileBytesSync.bind(fileSystem);
      fileSystem.readFileBytesSync = (path) => {
        if (path.startsWith('/work/')) read.push(path);
        return bytes(path);
      };
    });
    return read;
  };
  expect(await reads(['-l', 'build.sh'])).toEqual(['/work/.bash_profile', '/work/other/build.sh']);
  expect(await reads(['build.sh'])).toEqual(['/work/build.sh']);
  expect(await reads(['--noprofile', '-l', 'build.sh'])).toEqual(['/work/build.sh']);
});

it.each([
  ['declare -A x', 'shell.builtin'],
  ['fi', 'syntax error'],
])('a login bash checks its file whole, after the profile: %s', async (text, told) => {
  const files = {
    '.bash_profile': 'echo in > profile\n',
    f: `echo bad > file\n${text}\n`,
    profile: null,
    file: null,
  };
  const result = await inWork(['-l', 'f'], home, files);
  expect(result.stderr).toContain(told);
  expect(result.files).toMatchObject({ profile: 'in\n', file: null });
});

/** What rifty refuses in the file, bash runs: the profile's EXIT cleans up in both. */
it.runIf(process.platform === 'linux')(
  "a refusal of a login bash's file runs the profile's EXIT, as bash's end of it",
  async () => {
    const files = {
      '.bash_profile': "echo in > lock; trap 'echo trap $?; rm lock' EXIT\n",
      f: 'declare -A x\n',
      lock: null,
    };
    const oracle = bashAnswer('bash', ['-l', 'f'], { ...env, ...home }, files);
    expect(oracle).toMatchObject({ status: 0, stdout: 'trap 0\n', files: { lock: null } });
    const result = await inWork(['-l', 'f'], home, files);
    expect(result).toMatchObject({ status: 1, stdout: 'trap 1\n', files: { lock: null } });
    expect(result.stderr).toMatch(/^bash: Not implemented: shell\.builtin /u);
  },
);

it("a refusal of a login bash's file stays told, with 1, whatever its profile did", async () => {
  const profile = "exec 2>/dev/null; echo in > lock; trap 'rm lock; exit 0' EXIT\n";
  const latin1 = (fileSystem: MemoryFsSync) =>
    fileSystem.writeFileSync('/work/f', Uint8Array.of(0x23, 0xe9, 0x0a));
  for (const [text, watch, told] of [
    ['declare -A x\n', undefined, 'shell.builtin'],
    ['', latin1, 'shell.script.encoding'],
  ] as const) {
    const files = { '/work/.bash_profile': profile, '/work/f': text };
    const result = await child(['-l', 'f'], 'bash', files, home, watch);
    expect(result).toMatchObject({ status: 1, stdout: '' });
    expect(result.stderr).toContain(`bash: Not implemented: ${told}`);
    expect(result.fileSystem.existsSync('/work/lock')).toBe(false);
  }
});

/** After a command bash computes `$_`; it takes no `GROUPS=…`. The value kept is not bash's. */
it.each([
  [':', '_', { _: '/usr/bin/bash' }],
  ['GROUPS=a', 'GROUPS', {}],
])('a login bash refuses after the profile %s, in a file as in a line: $%s', async (...row) => {
  const [profile, name, given] = row;
  const files = { '/work/.bash_profile': `${profile}\n`, '/work/f': `echo "$${name}"\n` };
  const refused = {
    status: 1,
    stdout: '',
    stderr: `bash: Not implemented: shell.special-parameter (${name})\n`,
  };
  const extra = { ...home, ...given };
  expect(await child(['-lc', files['/work/f']], 'bash', files, extra)).toMatchObject(refused);
  expect(await child(['-l', 'f'], 'bash', files, extra)).toMatchObject(refused);
});

/** Gaps (docs/backlog/shell/bash-program.md): what bash answers, and what rifty does. */
it.runIf(process.platform === 'linux').each([
  ['BASH_ENV=$HOME/e\n', 'env\nfile\n', { status: 0, stdout: 'file\n', stderr: '' }],
  ['export BASH_ENV=$HOME/e\n', 'env\nfile\n', { status: 0, stdout: 'file\n', stderr: '' }],
  ['echo a\nfi\n', 'a\nfile\n', { status: 2, stdout: '' }],
])('a gap of a login bash: the profile %j', async (profile, stdout, own) => {
  const files = { '.bash_profile': profile, e: 'echo env\n', f: 'echo file\n' };
  for (const argv of [
    ['-l', 'f'],
    ['-lc', 'echo file'],
  ]) {
    const oracle = bashAnswer('bash', argv, { ...env, ...home }, files);
    expect(oracle).toMatchObject({ status: 0, stdout });
    expect(await inWork(argv, home, files)).toMatchObject(own);
  }
});

/**
 * Gaps of every bash that looks for its file, a login one's profile or a line before it:
 * docs/backlog/shell/path-tilde-search.md, docs/backlog/shell/bash-program.md,
 * docs/backlog/vfs/mode-enforcement.md, docs/backlog/runtime-js/cwd-held-directory.md.
 */
const bin = { 'bin/foo': 'echo bin\n' };
const bins = { ...bin, 'b/foo': 'echo b\n' };
const nested = { ...bin, 'b/bin/foo': 'echo nested\n' };
const from = { 'bin/foo': 'echo "${BASH_SOURCE[0]}"\n' };
it.runIf(process.platform === 'linux').each([
  ['PATH="~/bin:$PATH"', bin, [0, 'bin\n'], [127, '']],
  ['PATH="~/bin:$HOME/b:$PATH"', bins, [0, 'bin\n'], [0, 'b\n']],
  ['cd bin; chmod 000 foo', bin, [126, ''], [0, 'bin\n']],
  ['PATH=$HOME/bin:$PATH; chmod 000 bin/foo', bin, [127, ''], [0, 'bin\n']],
  ['PATH=$HOME/bin:$HOME/b:$PATH; chmod 000 bin/foo', bins, [0, 'b\n'], [0, 'bin\n']],
  ['CDPATH=$HOME/b; cd bin >/dev/null', nested, [0, 'nested\n'], [0, 'bin\n']],
  ['PATH=$HOME/bin/:$PATH', from, [0, '/work/bin/foo\n'], [0, '/work/bin//foo\n']],
  // Started in the directory the profile renames.
  ['mv $HOME/bin $HOME/old', bin, [0, 'bin\n'], [127, ''], 'cd bin; '],
  ['mv $HOME/bin $HOME/old; mv $HOME/b $HOME/bin', bins, [0, 'bin\n'], [0, 'b\n'], 'cd bin; '],
])('a gap with and without -l: %s', async (before, given, bash, own, start = '') => {
  const files = { '.bash_profile': `${before}\n`, ...given };
  for (const argv of [
    start ? ['-c', `${start}bash -l foo`] : ['-l', 'foo'],
    ['-c', `${start}${before}; bash foo`],
  ]) {
    const oracle = bashAnswer('bash', argv, { ...env, ...home }, files);
    expect([oracle.status, oracle.stdout]).toEqual(bash);
    const { status, stdout } = await inWork(argv, home, files);
    expect([status, stdout]).toEqual(own);
  }
});
