/**
 * In bash, a PATH hit whose `#!` interpreter does not start (B39), against GNU bash 5.3.9, recorded
 * (`fixtures/bash/bash-path-interpreter-5.3.9.json`, `_bash-program-oracle.ts`; capture:
 * `fixtures/bash/capture-bash-path-interpreter.sh`): bash stops at it (126 `bad interpreter`) and
 * names it; dash's execvp goes on to the next `pick`. Bash 5.2 words and numbers that stop
 * otherwise (`cannot execute: required file not found`, 127).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { type ChildCommandFound, createShellChildCommands } from '../src/child-commands.ts';
import type { ChildCommandIo, ChildCommandStdio } from '../src/exec-commands.ts';
import { Shell } from '../src/index.ts';
import { recordedAnswers } from './_bash-program-oracle.ts';

/** Paths under `/work`: rifty's directory; the host's is a fresh one, `/work` in its answers. */
type Files = Record<string, readonly [text: string, mode: number] | { readonly link: string }>;
interface Result {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
}
const ENV = { PATH: 'first:second:/usr/bin:/bin', HOME: '/home/u' };

const recorded = recordedAnswers<Result>(
  new URL('../fixtures/bash/bash-path-interpreter-5.3.9.json', import.meta.url),
);
// The recording's env is GNU's (CI's); another (uutils) words its miss otherwise.
const GNU_ENV = spawnSync('/usr/bin/env', ['--version'], { encoding: 'utf8' }).stdout.includes(
  'GNU coreutils',
);

/** `tree` on this host, in a directory of its own. */
function host(tree: Files) {
  let dir: string | undefined;
  const here = (text: string) => text.replaceAll('/work', dir!);
  return {
    run(file: string, args: readonly string[]): Result {
      if (dir === undefined) {
        dir = mkdtempSync(join(tmpdir(), 'rifty-b39-'));
        for (const [each, entry] of Object.entries(tree)) {
          mkdirSync(dirname(join(dir, each)), { recursive: true });
          if ('link' in entry) {
            symlinkSync(here(entry.link), join(dir, each));
            continue;
          }
          writeFileSync(join(dir, each), here(entry[0]));
          chmodSync(join(dir, each), entry[1]);
        }
      }
      const { error, stdout, stderr, status } = spawnSync(here(file), args.map(here), {
        cwd: dir,
        env: ENV,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (error) throw error;
      const back = (text: string) => text.replaceAll(dir!, '/work');
      return { stdout: back(stdout), stderr: back(stderr), status };
    },
    dispose() {
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** `tree` as rifty's files. */
function fileSystem(tree: Files) {
  const fs = new MemoryFsSync();
  for (const [file, entry] of Object.entries(tree)) {
    fs.mkdirSync(dirname(join('/work', file)), { recursive: true });
    if ('link' in entry) fs.symlinkSync(entry.link, join('/work', file));
    else fs.writeFileSync(join('/work', file), new TextEncoder().encode(entry[0]), entry[1]);
  }
  return fs;
}

/** `tree` in rifty: `child_process`'s start of `file`. */
function machine(tree: Files) {
  const fs = fileSystem(tree);
  const at = { cwd: '/work', env: ENV, programs: [] };
  const commands = createShellChildCommands({ fileSystem: () => fs });
  // A child process (a sh file, `#!` with no interpreter) starts as found, here.
  const io = (stdio: ChildCommandStdio): ChildCommandIo => ({
    ...stdio,
    programs: [],
    spawn: (_name, _args, child, its) => start(child, its),
  });
  const start = async (found: ChildCommandFound, stdio: ChildCommandStdio) => {
    if (found.kind !== 'program' && found.kind !== 'sh') throw new Error(found.kind);
    return found.run(io(stdio));
  };
  return async (file: string, args: readonly string[]): Promise<Result> => {
    const found = commands.lookup(file, args, at);
    if (found.kind === 'error') throw new Error(found.code);
    if (found.kind === 'refusal') throw found.error;
    const out = { stdout: '', stderr: '' };
    const into = (name: keyof typeof out) => ({
      write: (chunk: string | Uint8Array) => {
        out[name] += Buffer.from(chunk).toString();
      },
    });
    const { code } = await start(found, { ...at, stdout: into('stdout'), stderr: into('stderr') });
    return { ...out, status: code };
  };
}

/** `tree` in rifty's terminal: a typed line. */
function terminal(tree: Files) {
  const fs = fileSystem(tree);
  const execBin = async () => {
    throw new Error('unexpected node');
  };
  return async (line: string): Promise<Result> => {
    const shell = new Shell({ cwd: '/work', env: ENV, fileSystem: fs, execBin });
    const { stdout, stderr, exitCode } = await shell.run(line);
    return { stdout, stderr, status: exitCode };
  };
}

/** As rifty's terminal words it: no line, as bash's prompt, and no `bash: `, which bash's prints. */
const typed = (answer: Result): Result => ({
  ...answer,
  stderr: answer.stderr.replace(/^bash: (line \d+: )?/gmu, ''),
});

/** Each row's answer in rifty is the recorded one. */
async function same(name: string, tree: Files, rows: readonly (readonly string[])[], also = true) {
  const live = host(tree);
  try {
    const rifty = machine(tree);
    for (const [file, ...args] of rows) {
      const label = [file, ...args].join(' ');
      const answer = recorded(`${name}|${label}`, () => live.run(file!, args), also);
      expect.soft(await rifty(file!, args), label).toEqual(answer);
    }
  } finally {
    live.dispose();
  }
}

const SECOND = ['#!/bin/bash\necho SECOND $*\n', 0o755] as const;
const CRLF = '#!/bin/bash\r\necho FIRST\n';
const AROUND: Files = {
  'idir/.keep': ['', 0o644],
  plain: ['echo plain\n', 0o644],
  dangling: { link: '/work/gone' },
  loop: { link: 'loop' },
  broken: ['#!/usr/bin/no-such-interp\n', 0o755],
  interp: ['#!/bin/sh\necho "interp: $*"\n', 0o755],
  lib: ['pick a\n', 0o644],
};
const BUILTINS = ['echo', 'printf', 'pwd', 'true', 'false', 'cd', 'kill'];
const GOOD = ['#!/bin/bash\necho GOOD\n', 0o755] as const;
const SUB: Files = {
  'second/pick': SECOND,
  'sub/second/pick': ['#!/bin/bash\necho SUBSECOND\n', 0o755],
};
/** bash's stop at `found: interpreter`, after `stdout`. */
const stop = (found: string, stdout = ''): Result => ({
  stdout,
  stderr: `bash: ${found}: bad interpreter: No such file or directory\n`,
  status: 126,
});
/** The first `pick` on PATH, by its `#!` line. */
const FIRST: Record<string, string> = {
  crlf: CRLF,
  absent: '#!/usr/bin/no-such-interp\n',
  'absent, relative': '#!./none\n',
  'under a file': '#!/work/plain/none\n',
  directory: '#!/work/idir\n',
  'directory, relative': '#!./idir\n',
  'not executable': '#!/work/plain\n',
  'a link to nothing': '#!/work/dangling\n',
  'a link to itself': '#!/work/loop\n',
  'a script whose own is absent': '#!/work/broken\n',
  // These start: a file with no interpreter is bash's, env looks for its program.
  empty: '#!\necho FIRST\n',
  'env, no program': '#!/usr/bin/env no-such-prog\n',
};
const LINES = [
  'pick a',
  'command pick a',
  'command -v pick',
  'which pick',
  'exec pick a',
  'pick; echo "after $?"',
  'set -e; pick; echo no',
  'pick | cat; echo $?',
  'x=$(pick); echo "$? $x"',
  'if command -v pick; then echo yes; fi',
  '. ./lib',
];

describe.runIf(process.platform === 'linux')('a PATH hit whose interpreter does not start', () => {
  for (const [kind, text] of Object.entries(FIRST))
    for (const second of [true, false])
      it(`first pick: ${kind}; a second pick on PATH: ${second}`, async () => {
        const tree: Files = {
          ...AROUND,
          'first/pick': [text, 0o755],
          'file.sh': ['#!/bin/bash\npick a\n', 0o755],
        };
        if (second) tree['second/pick'] = SECOND;
        const rows = [
          ...LINES.map((line) => ['bash', '-c', line]),
          ['./file.sh'],
          ['bash', 'file.sh'],
          // dash's execvp goes on.
          ...(second ? [['sh', '-c', 'pick a']] : []),
        ];
        await same(`${kind}|${second}`, tree, rows, GNU_ENV || !kind.startsWith('env'));
      });

  it('without its execute bit it is passed over', async () => {
    const tree: Files = { 'first/pick': [CRLF, 0o644], 'second/pick': SECOND };
    const rows = ['pick a', 'command -v pick', 'which pick'].map((line) => ['bash', '-c', line]);
    await same('no execute bit', tree, rows);
  });

  it('named as a builtin and as a program of this machine', async () => {
    const tree: Files = { 'first/echo': [CRLF, 0o755], 'first/basename': [CRLF, 0o755] };
    const lines = ['echo hi', 'command -v echo', 'basename /a/b', 'command -v basename'];
    await same(
      'command name',
      tree,
      lines.map((line) => ['bash', '-c', line]),
    );
  });

  it('`exec` on an absolute PATH, names asked in a bash file', async () => {
    const tree: Files = {
      ...AROUND,
      'first/pick': [CRLF, 0o755],
      'second/pick': SECOND,
      'names.sh': ['#!/bin/bash\ncommand -v pick\nwhich pick\nenv which pick\n', 0o755],
    };
    const line = 'PATH=/work/first:/work/second:/bin; exec pick a';
    await same('absolute, file', tree, [['bash', '-c', line], ['./names.sh']]);
  });

  it('a Shell of `binSh` without a name goes on, as dash', async () => {
    const tree: Files = { 'first/pick': [CRLF, 0o755], 'second/pick': SECOND };
    const live = host(tree);
    try {
      const answer = recorded('binSh|sh -c pick a', () => live.run('sh', ['-c', 'pick a']));
      const execBin = async () => {
        throw new Error('unexpected node');
      };
      const shell = new Shell({
        cwd: '/work',
        env: ENV,
        fileSystem: fileSystem(tree),
        execBin,
        binSh: true,
      });
      const { stdout, stderr, exitCode } = await shell.run('pick a');
      expect({ stdout, stderr, status: exitCode }).toEqual(answer);
    } finally {
      live.dispose();
    }
  });

  // env and the like run this bash's `which`: its search is bash's.
  it.each([true, false])('`which` by a wrapper; a second pick on PATH: %s', async (second) => {
    const tree: Files = { ...AROUND, 'first/pick': [CRLF, 0o755] };
    if (second) tree['second/pick'] = SECOND;
    const lines = [
      'env which pick',
      'echo pick | xargs which',
      'timeout 5 which pick',
      'find lib -exec which pick \\;',
      '/usr/bin/which pick',
    ];
    await same(
      `wrapper|${second}`,
      tree,
      lines.map((line) => ['bash', '-c', line]),
    );
  });

  /** Where rifty is not bash (compat «Finding a command», «Running a file»): both answers. */
  const DECLARED: Record<string, [tree: Files, line: string, bash: string, rifty: Result]> = {
    'a project file as interpreter': [
      { 'first/pick': ['#!/work/interp\n', 0o755], 'second/pick': SECOND },
      'pick a',
      'interp: first/pick a\n',
      stop('first/pick: /work/interp'),
    ],
    'cat as interpreter': [
      { 'first/pick': ['#!/bin/cat\n', 0o755], 'second/pick': SECOND },
      'pick',
      '#!/bin/cat\n',
      stop('first/pick: /bin/cat'),
    ],
    'basename as interpreter': [
      { 'first/pick': ['#!/usr/bin/basename\n', 0o755], 'second/pick': SECOND },
      'pick',
      'pick\n',
      stop('first/pick: /usr/bin/basename'),
    ],
    // `which` is a program and knows no builtin; rifty's prints these names, as on main.
    'which of builtins': [
      Object.fromEntries(BUILTINS.map((name) => [`first/${name}`, [CRLF, 0o755]])),
      `which ${BUILTINS.join(' ')}`,
      BUILTINS.map((name) => `first/${name}\n`).join(''),
      { stdout: BUILTINS.map((name) => `${name}\n`).join(''), stderr: '', status: 0 },
    ],
    'which of a builtin by env': [
      { 'first/echo': [CRLF, 0o755] },
      'env which echo',
      'first/echo\n',
      { stdout: 'echo\n', stderr: '', status: 0 },
    ],
    // No hash of the commands found: bash keeps `second/pick`, broken or not the new first one.
    'the hash, cd': [
      { ...SUB, 'sub/first/pick': [CRLF, 0o755] },
      'pick; cd sub; pick',
      'SECOND\nSUBSECOND\n',
      stop('first/pick: /bin/bash^M', 'SECOND\n'),
    ],
    'the hash, cd, a good first': [
      { ...SUB, 'sub/first/pick': GOOD },
      'pick; cd sub; pick',
      'SECOND\nSUBSECOND\n',
      { stdout: 'SECOND\nGOOD\n', stderr: '', status: 0 },
    ],
    'the hash, chmod': [
      { 'first/pick': [CRLF, 0o644], 'second/pick': SECOND },
      'pick; chmod +x first/pick; pick',
      'SECOND\nSECOND\n',
      stop('first/pick: /bin/bash^M', 'SECOND\n'),
    ],
    'the hash, chmod, a good first': [
      { 'first/pick': [GOOD[0], 0o644], 'second/pick': SECOND },
      'pick; chmod +x first/pick; pick',
      'SECOND\nSECOND\n',
      { stdout: 'SECOND\nGOOD\n', stderr: '', status: 0 },
    ],
    // A literal `~` of PATH: bash's search reads HOME there, rifty a directory of that name.
    'a tilde of PATH': [
      { '~/bin/pick': [CRLF, 0o755], 'second/pick': SECOND },
      "PATH='~/bin':second:/bin; pick",
      'SECOND\n',
      stop('~/bin/pick: /bin/bash^M'),
    ],
    'a tilde of PATH, a good first': [
      { '~/bin/pick': GOOD, 'second/pick': SECOND },
      "PATH='~/bin':second:/bin; pick",
      'SECOND\n',
      { stdout: 'GOOD\n', stderr: '', status: 0 },
    ],
  };
  it.each(Object.entries(DECLARED))('declared: %s', async (name, [files, line, bash, rifty]) => {
    const tree = { ...AROUND, ...files };
    const live = host(tree);
    try {
      const args = ['-c', line];
      const answer = recorded(`declared|${name}|${line}`, () => live.run('bash', args));
      expect(answer).toEqual({ stdout: bash, stderr: '', status: 0 });
      expect(await machine(tree)('bash', args)).toEqual(rifty);
    } finally {
      live.dispose();
    }
  });

  // No search: bash tells the file as named, 126 after `bash: `.
  it('a name with a slash', async () => {
    const args = ['-c', './first/pick a'];
    await same('slash, crlf', { 'first/pick': [CRLF, 0o755] }, [['bash', ...args]]);
    const tree: Files = { ...AROUND, 'first/pick': [FIRST.absent!, 0o755] };
    const live = host(tree);
    try {
      const said =
        './first/pick: /usr/bin/no-such-interp: bad interpreter: No such file or directory\n';
      const answer = recorded('slash|bash -c ./first/pick a', () => live.run('bash', args));
      expect(answer).toEqual({ stdout: '', stderr: `bash: ${said}`, status: 126 });
      expect(await machine(tree)('bash', args)).toEqual(answer);
    } finally {
      live.dispose();
    }
  });

  for (const [kind, text] of Object.entries(FIRST))
    it(`a name with a slash, in bash and its file, by exec: ${kind}`, async () => {
      const tree: Files = {
        ...AROUND,
        'first/pick': [text, 0o755],
        'slash.sh': ['#!/bin/bash\n./first/pick a\n', 0o755],
      };
      const rows = [
        ['bash', '-c', './first/pick a'],
        ['bash', '-c', 'exec ./first/pick a'],
        ['./slash.sh'],
      ];
      await same(`slash|${kind}`, tree, rows, GNU_ENV || !kind.startsWith('env'));
    });

  // `exec` names the file from the cwd, as written: no `..`, `.` or `//` of it is resolved.
  it('by exec, a name that is no plain path', async () => {
    const tree: Files = {
      ...AROUND,
      'first/pick': [FIRST.absent!, 0o755],
      deep: { link: 'real/deep' },
      'real/deep/.keep': ['', 0o644],
      'real/pick': [FIRST.absent!, 0o755],
    };
    const lines = [
      'exec ./idir/../first/pick',
      'exec idir/../first/pick',
      'exec .//first/pick',
      'exec ././first/pick',
      'exec deep/../pick',
      'exec /work/idir/../first/pick',
      'cd idir; exec ../first/pick',
      'cd /; exec ./work/first/pick',
      'PATH=./idir/../first:/bin; exec pick',
    ];
    await same(
      'exec, as written',
      tree,
      lines.map((line) => ['bash', '-c', line]),
    );
  });

  // bash puts no second `/` after an entry that ends with one, and reads an empty one as `.`.
  it('found by an entry of PATH that is empty or ends with a slash', async () => {
    const tree: Files = {
      ...AROUND,
      'first/pick': [FIRST.absent!, 0o755],
      pick: [FIRST.absent!, 0o755],
    };
    const lines = ['first/', 'first//', './first/', '/work/first/', '', './', '/work/'].flatMap(
      (entry) => ['pick', 'exec pick'].map((line) => `PATH=${entry}:/bin; ${line}`),
    );
    await same(
      'an entry with a slash',
      tree,
      lines.map((line) => ['bash', '-c', line]),
    );
  });

  // Its words are not dash's: status and stdout.
  it.each(['./first/pick a', './first/pick; echo $?'])(
    'a Shell of `binSh` without a name, a name with a slash: %s',
    async (line) => {
      const tree: Files = { ...AROUND, 'first/pick': [FIRST.absent!, 0o755] };
      const live = host(tree);
      try {
        const { stdout, status } = recorded(`binSh|sh -c ${line}`, () =>
          live.run('sh', ['-c', line]),
        );
        const shell = new Shell({
          cwd: '/work',
          env: ENV,
          fileSystem: fileSystem(tree),
          execBin: async () => {
            throw new Error('unexpected node');
          },
          binSh: true,
        });
        const answer = await shell.run(line);
        expect({ stdout: answer.stdout, status: answer.exitCode }).toEqual({ stdout, status });
      } finally {
        live.dispose();
      }
    },
  );

  // The terminal stops where `bash -c` does, with its status and words (`typed`).
  for (const [kind, text] of Object.entries(FIRST))
    for (const second of [true, false])
      it(`typed in the terminal: first pick: ${kind}; a second pick on PATH: ${second}`, async () => {
        const tree: Files = {
          ...AROUND,
          'first/pick': [text, 0o755],
        };
        if (second) tree['second/pick'] = SECOND;
        const live = host(tree);
        try {
          const rifty = terminal(tree);
          const lines = [
            'pick a',
            'pick; echo "after $?"',
            'set -e; pick; echo no',
            'x=$(pick); echo "$? $x"',
            './first/pick a',
          ];
          const also = GNU_ENV || !kind.startsWith('env');
          for (const line of lines) {
            // The rows of `bash -c` above where they are the same line.
            const row = `${LINES.includes(line) ? '' : 'typed|'}${kind}|${second}|bash -c ${line}`;
            const answer = recorded(row, () => live.run('bash', ['-c', line]), also);
            expect.soft(await rifty(line), line).toEqual(typed(answer));
          }
        } finally {
          live.dispose();
        }
      });
});
