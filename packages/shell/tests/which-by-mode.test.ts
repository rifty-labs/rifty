/**
 * `which` and `command -v` answer by a file's mode, not by whether it would start (B39), against
 * recorded answers (`fixtures/bash/which-by-mode-5.3.9.json`, its `#versions`; capture:
 * `fixtures/bash/capture-which-by-mode.sh`): debianutils `which` and dash's `command -v` name the
 * first regular file with its execute bit on PATH, bash's `command -v` that or else the first file
 * (none after a directory of that name); none passes over a file whose `#!` interpreter does not start.
 * A name with a `/` by the same bit; dash's `command -v` whatever the mode.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { type ChildCommandFound, createShellChildCommands } from '../src/child-commands.ts';
import type { ChildCommandIo, ChildCommandStdio } from '../src/exec-commands.ts';
import { Shell } from '../src/index.ts';
import { recordedAnswers } from './_bash-program-oracle.ts';

/** Paths under `/work`: rifty's directory; the host's is a fresh one, `/work` in its answers. */
type Files = Record<string, readonly [text: string, mode: number]>;
interface Result {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
}
const ENV = { PATH: 'first:second:/usr/bin:/bin', HOME: '/home/u' };

const recorded = recordedAnswers<Result>(
  new URL('../fixtures/bash/which-by-mode-5.3.9.json', import.meta.url),
);
/** The recording's dash and `which` are CI's (ubuntu 24.04); another host answers by the recording. */
const version = (name: string) =>
  spawnSync('dpkg-query', ['-W', '-f', '${Version}', name], { encoding: 'utf8' }).stdout ?? '';
const CI_USERLAND = version('dash').startsWith('0.5.12') && version('debianutils') === '5.17build1';

/** `tree` on this host, in a directory of its own. */
function host(tree: Files) {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-which-'));
  const here = (text: string) => text.replaceAll('/work', dir);
  for (const [file, [text, mode]] of Object.entries(tree)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), here(text));
    chmodSync(join(dir, file), mode);
  }
  return {
    run(argv: readonly string[], env = ENV, cwd = '/work'): Result {
      const { error, stdout, stderr, status } = spawnSync(argv[0]!, argv.slice(1).map(here), {
        cwd: here(cwd),
        env: Object.fromEntries(Object.entries(env).map(([key, value]) => [key, here(value)])),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (error) throw error;
      const back = (text: string) => text.replaceAll(dir, '/work');
      return { stdout: back(stdout), stderr: back(stderr), status };
    },
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** `tree` as rifty's files. */
function fileSystem(tree: Files) {
  const fs = new MemoryFsSync();
  for (const [file, [text, mode]] of Object.entries(tree)) {
    fs.mkdirSync(dirname(join('/work', file)), { recursive: true });
    fs.writeFileSync(join('/work', file), new TextEncoder().encode(text), mode);
  }
  return fs;
}

/** `tree` in a store that says of the files `which` picks that their mode is not kept. */
function unkept(tree: Files, which: (path: string) => boolean) {
  const fs = fileSystem(tree);
  const { statSync, lstatSync, statSyncOrNull } = fs;
  const told = <T extends object | null>(path: string, stat: T): T =>
    stat && which(path) ? { ...stat, modeKept: false } : stat;
  fs.statSync = (path) => told(path, statSync.call(fs, path));
  fs.lstatSync = (path) => told(path, lstatSync.call(fs, path));
  fs.statSyncOrNull = (path) => told(path, statSyncOrNull.call(fs, path));
  return fs;
}

/** `tree` in rifty: `child_process`'s start of `argv`. */
async function child(
  tree: Files,
  argv: readonly string[],
  env = ENV,
  fs = fileSystem(tree),
): Promise<Result> {
  const at = { cwd: '/work', env, programs: [] };
  const io = (stdio: ChildCommandStdio): ChildCommandIo => ({
    ...stdio,
    programs: [],
    spawn: (_name, _args, found, its) => start(found, its),
  });
  const start = async (found: ChildCommandFound, stdio: ChildCommandStdio) => {
    if (found.kind !== 'program' && found.kind !== 'sh') throw new Error(found.kind);
    return found.run(io(stdio));
  };
  const found = createShellChildCommands({ fileSystem: () => fs }).lookup(
    argv[0]!,
    argv.slice(1),
    at,
  );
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
}

/** A typed line in rifty's terminal; `ran` collects the node programs it starts. */
async function typed(fs: MemoryFsSync, line: string, env = ENV, cwd = '/work', ran: string[] = []) {
  const execBin = async (path: string) => {
    ran.push(path);
    return 0;
  };
  const shell = new Shell({ cwd, env, fileSystem: fs, execBin });
  const { stdout, stderr, exitCode } = await shell.run(line);
  return { stdout, stderr, status: exitCode };
}

const GOOD = ['#!/bin/bash\necho SECOND\n', 0o755] as const;
/** A first `pick` without its execute bit, by what it is. */
const NO_BIT: Record<string, string> = {
  bash: '#!/bin/bash\necho FIRST\n',
  sh: '#!/bin/sh\necho FIRST\n',
  'no #!': 'echo FIRST\n',
  node: '#!/usr/bin/env node\nconsole.log("FIRST")\n',
};
/** A first `pick` with its bit whose interpreter does not start. */
const NOT_STARTED: Record<string, string> = {
  crlf: '#!/bin/bash\r\necho FIRST\n',
  absent: '#!/usr/bin/no-such-interp\n',
};
const SECONDS: Record<string, Files> = {
  none: {},
  good: { 'second/pick': GOOD },
  'no bit': { 'second/pick': [GOOD[0], 0o644] },
};
const ASKED = ['which pick', 'command -v pick'];
/** A name with a `/`, and a directory of the name before the file. */
const SPELLED: Record<string, readonly [name: string, PATH: string]> = {
  'a name with /': ['./first/pick', ENV.PATH],
  'a directory first': ['pick', `dir:${ENV.PATH}`],
};

describe.runIf(process.platform === 'linux')('which and command -v by the file mode', () => {
  const cases = [
    ...Object.entries(NO_BIT).map(([kind, text]) => [`no bit, ${kind}`, text, 0o644] as const),
    ...Object.entries(NOT_STARTED).map(
      ([kind, text]) => [`does not start, ${kind}`, text, 0o755] as const,
    ),
  ];
  for (const [kind, text, mode] of cases)
    for (const [second, files] of Object.entries(SECONDS))
      it(`first pick: ${kind}; second: ${second}`, async () => {
        const tree: Files = { 'first/pick': [text, mode], ...files };
        const live = host(tree);
        try {
          for (const line of ASKED) {
            for (const shell of ['bash', 'sh']) {
              const argv = [shell, '-c', line];
              // dash and `which` are the recording's only on CI's userland.
              const also = CI_USERLAND || (shell === 'bash' && line.startsWith('command'));
              const answer = recorded(
                `${kind}|${second}|${argv.join(' ')}`,
                () => live.run(argv),
                also,
              );
              expect.soft(await child(tree, argv), argv.join(' ')).toEqual(answer);
              // The terminal is bash at a prompt.
              if (shell === 'bash')
                expect.soft(await typed(fileSystem(tree), line), `typed ${line}`).toEqual(answer);
            }
          }
          const answer = recorded(
            `${kind}|${second}|which pick`,
            () => live.run(['which', 'pick']),
            CI_USERLAND,
          );
          expect.soft(await child(tree, ['which', 'pick']), 'spawn which').toEqual(answer);
        } finally {
          live.dispose();
        }
      });

  // dash's `command -v` prints a path that is there, whatever its mode; `which` and bash read the bit.
  for (const [what, [name, PATH]] of Object.entries(SPELLED))
    for (const [kind, text, mode] of [...cases, ['its bit', GOOD[0], 0o755] as const])
      it(`${what}: ${kind}`, async () => {
        const tree: Files = { 'first/pick': [text, mode], 'dir/pick/in': ['', 0o644] };
        const env = { ...ENV, PATH };
        const live = host(tree);
        try {
          for (const argv of [
            ['bash', '-c', `which ${name}`],
            ['bash', '-c', `command -v ${name}`],
            ['sh', '-c', `which ${name}`],
            ['sh', '-c', `command -v ${name}`],
            ['which', name],
          ]) {
            const line = argv[2] ?? '';
            const also = CI_USERLAND || (argv[0] === 'bash' && line.startsWith('command'));
            const key = `${what}|${kind}|${argv.join(' ')}`;
            const answer = recorded(key, () => live.run(argv, env), also);
            expect.soft(await child(tree, argv, env), argv.join(' ')).toEqual(answer);
            if (argv[0] === 'bash')
              expect
                .soft(await typed(fileSystem(tree), line, env), `typed ${line}`)
                .toEqual(answer);
          }
        } finally {
          live.dispose();
        }
      });

  for (const [kind, text] of Object.entries(NO_BIT))
    it(`a \`binSh\` shell without \`shName\`: \`command -v\` prints a path as dash, no bit, ${kind}`, async () => {
      const fs = fileSystem({ 'first/pick': [text, 0o644] });
      const shell = new Shell({ cwd: '/work', env: ENV, fileSystem: fs, binSh: true });
      // dash's recorded row: «a name with /|no bit, …|sh -c command -v ./first/pick».
      const answer = { stdout: './first/pick\n', exitCode: 0 };
      expect(await shell.run('command -v ./first/pick')).toMatchObject(answer);
    });

  it('a directory of the name in a nearer .bin: bash names no file without its bit after it', async () => {
    const tree: Files = {
      'w/node_modules/.bin/pick/in': ['', 0o644],
      'node_modules/.bin/pick': [NO_BIT.node!, 0o644],
    };
    const live = host(tree);
    try {
      const PATH = `${ENV.PATH}:/work/w/node_modules/.bin:/work/node_modules/.bin`;
      const answer = recorded('a directory in the nearer .bin|bash -c command -v pick', () =>
        live.run(['bash', '-c', 'command -v pick'], { ...ENV, PATH }, '/work/w'),
      );
      expect(await typed(fileSystem(tree), 'command -v pick', ENV, '/work/w')).toEqual(answer);
    } finally {
      live.dispose();
    }
  });

  // B39 (b): the terminal's upward `node_modules/.bin`, rifty's, searched after PATH: as a PATH entry.
  for (const mode of [0o644, 0o755])
    it(`a launcher in the upward .bin, mode ${mode.toString(8)}`, async () => {
      const tree: Files = { 'w/node_modules/.bin/disabled': ['#!/bin/bash\necho ran\n', mode] };
      const live = host(tree);
      try {
        const path = `${ENV.PATH}:/work/w/node_modules/.bin:/work/node_modules/.bin`;
        for (const line of ['which disabled', 'command -v disabled']) {
          const argv = ['bash', '-c', line];
          const also = CI_USERLAND || line.startsWith('command');
          const answer = recorded(
            `bin ${mode.toString(8)}|${argv.join(' ')}`,
            () => live.run(argv, { ...ENV, PATH: path }, '/work/w'),
            also,
          );
          expect.soft(await typed(fileSystem(tree), line, ENV, '/work/w'), line).toEqual(answer);
        }
      } finally {
        live.dispose();
      }
    });

  // The OPFS per-file layout (`FsStat.modeKept`), in the browser: tests/browser-unit/which-files-layout.spec.ts;
  // through each wrapper: workbench `stat-mode-kept-wrappers.test.ts`.
  it('a store that keeps no modes: what a start finds, by no bit but a bash script’s', async () => {
    const tree: Files = {
      'node_modules/.bin/eslint': [NO_BIT.node!, 0o644],
      'first/pick': [NO_BIT.node!, 0o644],
      'first/script': [NO_BIT.bash!, 0o644],
    };
    const fs = unkept(tree, () => true);
    const sh = new Shell({ cwd: '/work', env: ENV, fileSystem: fs, binSh: true, shName: 'sh' });
    for (const ask of ['which', 'command -v'])
      expect.soft(await sh.run(`${ask} pick`), `sh ${ask}`).toMatchObject({
        stdout: 'first/pick\n',
        exitCode: 0,
      });
    expect.soft(await typed(fs, 'which script')).toEqual({ stdout: '', stderr: '', status: 1 });
    const spawned = await child(tree, ['which', 'pick'], ENV, fs);
    expect.soft(spawned, 'spawn which').toEqual({ stdout: 'first/pick\n', stderr: '', status: 0 });
    for (const name of ['eslint', './node_modules/.bin/eslint'])
      for (const ask of ['which', 'command -v']) {
        const stdout = `${name.startsWith('.') ? name : '/work/node_modules/.bin/eslint'}\n`;
        const answer = { stdout, stderr: '', status: 0 };
        expect.soft(await typed(fs, `${ask} ${name}`), `${ask} ${name}`).toEqual(answer);
      }
  });

  // No host puts both on one PATH today; the rule is the file's: a kept mode is read, from the first file without
  // one on the search is a start's.
  it.each([
    ['kept without its bit, then not kept', 0o644, 0o644, 'second', 'second/pick'],
    ['not kept, then kept with its bit', 0o644, 0o755, 'first', 'first/pick'],
    ['kept with its bit, then not kept', 0o755, 0o644, 'second', 'first/pick'],
    ['a chmod -x of this session, not kept', 0o600, 0o644, 'first', 'first/pick'],
  ])('by the file: %s', async (_case, first, second, not, named) => {
    const tree: Files = {
      'first/pick': [NO_BIT.node!, first],
      'second/pick': [NO_BIT.node!, second],
    };
    const answer = { stdout: `${named}\n`, stderr: '', status: 0 };
    const fs = () => unkept(tree, (path) => path.startsWith(`/work/${not}/`));
    for (const line of ASKED) {
      expect.soft(await typed(fs(), line), `typed ${line}`).toEqual(answer);
      for (const shell of ['bash', 'sh'])
        expect.soft(await child(tree, [shell, '-c', line], ENV, fs()), line).toEqual(answer);
    }
    expect.soft(await child(tree, ['which', 'pick'], ENV, fs()), 'spawn which').toEqual(answer);
    const all = await typed(fs(), 'which -a pick');
    expect.soft(all.stderr).toContain('Not implemented: shell.which.-a');
  });

  it.each([
    ['an interpreter that is absent', NOT_STARTED.absent!],
    ['a bash script', NO_BIT.bash!],
  ])(
    'by the file: bash keeps the first without its bit past one not kept that does not start, %s',
    async (_case, text) => {
      const tree: Files = { 'first/pick': [NO_BIT.node!, 0o644], 'second/pick': [text, 0o644] };
      const fs = unkept(tree, (path) => path.startsWith('/work/second/'));
      // bash's recorded row: «no bit, node|no bit|bash -c command -v pick».
      const answer = { stdout: 'first/pick\n', stderr: '', status: 0 };
      expect(await child(tree, ['bash', '-c', 'command -v pick'], ENV, fs)).toEqual(answer);
    },
  );

  // Declared (compat «Finding a command», `vfs/mode-enforcement`): a tree saved before ADR-0596 reads
  // its files 0o644 (`mode: null`, vfs `opfs-replica-codec.test.ts` «opens a pre-change segment with
  // the Linux defaults»); `which` does not find its launcher, the launcher still runs.
  it('declared: a launcher of a tree saved without modes', async () => {
    const tree: Files = {
      'node_modules/.bin/eslint': ['#!/usr/bin/env node\nconsole.log("lint")\n', 0o644],
    };
    const fs = fileSystem(tree);
    const ran: string[] = [];
    expect(await typed(fs, 'which eslint')).toEqual({ stdout: '', stderr: '', status: 1 });
    expect(await typed(fs, 'eslint', ENV, '/work', ran)).toMatchObject({ status: 0 });
    expect(ran).toEqual(['/work/node_modules/.bin/eslint']);
  });
});
