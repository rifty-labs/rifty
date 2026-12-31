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

/** `tree` in rifty: `child_process`'s start of `file`. */
function machine(tree: Files) {
  const fs = new MemoryFsSync();
  for (const [file, entry] of Object.entries(tree)) {
    fs.mkdirSync(dirname(join('/work', file)), { recursive: true });
    if ('link' in entry) fs.symlinkSync(entry.link, join('/work', file));
    else fs.writeFileSync(join('/work', file), new TextEncoder().encode(entry[0]), entry[1]);
  }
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

  // Declared (compat «Running a file»): Linux runs a script as interpreter, rifty none.
  it('a project file as interpreter: bash stops there too', async () => {
    const tree: Files = {
      ...AROUND,
      'first/pick': ['#!/work/interp\n', 0o755],
      'second/pick': SECOND,
    };
    const live = host(tree);
    try {
      const args = ['-c', 'pick a'];
      const answer = recorded('project file|bash -c pick a', () => live.run('bash', args));
      expect(answer).toEqual({ stdout: 'interp: first/pick a\n', stderr: '', status: 0 });
      expect(await machine(tree)('bash', args)).toEqual({
        stdout: '',
        stderr: 'bash: first/pick: /work/interp: bad interpreter: No such file or directory\n',
        status: 126,
      });
    } finally {
      live.dispose();
    }
  });
});
