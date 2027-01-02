import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { type ChildCommandLookup, createShellChildCommands } from '../src/child-commands.ts';
import { type BinExecutor, Shell } from '../src/index.ts';
import { shProcess } from './_sh-handoff.ts';

// env finds node on PATH (Linux): a PATH that runs one holds node's dir, `/usr/local/bin` here.
const NODE_BIN = '#!/usr/bin/env node\nconsole.log(1);\n';

function recording(): { calls: string[]; execBin: BinExecutor } {
  const calls: string[] = [];
  return {
    calls,
    execBin: async (path, args) => {
      calls.push([path, ...args].join(' '));
      return 0;
    },
  };
}

describe('Shell PATH resolution', () => {
  it('finds a bare name through the env PATH before the upward .bin', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({
      '/tools/bin/tool': NODE_BIN,
      '/proj/node_modules/.bin/tool': NODE_BIN,
    });
    for (const file of ['/tools/bin/tool', '/proj/node_modules/.bin/tool'])
      fileSystem.chmodSync(file, 0o755);
    const { calls, execBin } = recording();
    const shell = new Shell({
      cwd: '/proj',
      env: { PATH: '/tools/bin:/usr/local/bin' },
      fileSystem,
      execBin,
    });

    expect(await shell.run('which tool')).toMatchObject({ stdout: '/tools/bin/tool\n' });
    await shell.run('tool a');
    expect(calls).toEqual(['/tools/bin/tool a']);
  });

  it('a prefix PATH assignment resolves that command; an empty entry is the cwd', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({ '/proj/tool': NODE_BIN, '/other/tool': NODE_BIN });
    const { calls, execBin } = recording();
    const env = { PATH: '/other:/usr/local/bin' };
    const shell = new Shell({ cwd: '/proj', env, fileSystem, execBin });

    await shell.run('PATH=:/usr/local/bin tool');
    await shell.run('tool');
    expect(calls).toEqual(['/proj/tool', '/other/tool']);
  });

  it('without PATH a bare name still falls to the upward .bin', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({ '/proj/node_modules/.bin/tool': NODE_BIN, '/proj/src/a': '' });
    const { calls, execBin } = recording();
    const shell = new Shell({ cwd: '/proj/src', fileSystem, execBin });

    await shell.run('tool');
    expect(calls).toEqual(['/proj/node_modules/.bin/tool']);
  });

  // Node 24.16.0 (dash): `exec('onlybin')` beside node_modules/.bin/onlybin, `.bin` not on PATH
  // → 127 `sh: 1: onlybin: not found`.
  it('binSh (child_process sh -c) finds a bare name on PATH only', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({ '/proj/node_modules/.bin/tool': NODE_BIN, '/tools/tool2': NODE_BIN });
    const { calls, execBin } = recording();
    const shell = new Shell({
      cwd: '/proj',
      env: { PATH: '/tools:/usr/local/bin' },
      fileSystem,
      execBin,
      binSh: true,
    });

    expect((await shell.run('tool')).exitCode).toBe(127);
    await shell.run('tool2');
    expect(calls).toEqual(['/tools/tool2']);
  });
});

describe('Shell runs a file by its #! line', () => {
  it.each([
    ['#!/usr/bin/env node\n', 'node'],
    ['#!/usr/local/bin/node --\n', 'interpreter-argument'],
    ['#!/usr/bin/node\n', 'node'],
  ])('%j', async (head, expected) => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({ '/p/x': `${head}1\n` });
    const { calls, execBin } = recording();
    const shell = new Shell({ cwd: '/p', fileSystem, execBin });
    if (expected === 'node') {
      expect(await shell.run('./x')).toMatchObject({ exitCode: 0 });
      expect(calls).toEqual(['/p/x']);
    } else {
      expect(await shell.run('./x')).toMatchObject({
        exitCode: 1,
        stderr: expect.stringMatching(/shell\.exec\.interpreter-argument/),
      });
    }
  });

  it('a file with no #! (or #!/bin/sh) starts sh with $0 as typed; a host without a sh process runs it here', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({ '/p/plain': 'echo hi\n', '/p/sh': '#!/bin/sh\necho hi\n' });
    const { calls, execBin } = recording();
    const sh = recording();
    const shell = new Shell({ cwd: '/p', fileSystem, execBin, execSh: sh.execBin });
    for (const line of ['./plain a', './sh a']) expect((await shell.run(line)).exitCode).toBe(0);
    expect(sh.calls).toEqual(['./plain a', './sh a']);
    fileSystem.loadFixture({
      '/p/own': '#!/bin/sh -e\necho "$0 $1"; X=1; cd /; false; echo no\n',
      '/p/exec': 'exec sh ./own "$@"\n',
      '/p/syntax': 'echo a\nfi\n',
    });
    const own = new Shell({ cwd: '/p', fileSystem, execBin });
    for (const [line, reading] of [
      ['./sh', [0, 'hi\n', '']],
      ['sh ./plain', [0, 'hi\n', '']],
      ['./own b; echo "$? [$X] $PWD"', [0, './own b\n1 [] /p\n', '']],
      ['sh ./exec c', [0, './own c\nno\n', '']],
      ['env ./own d', [1, './own d\n', '']],
      ['./syntax', [2, '', './syntax: 2: Syntax error: "fi" unexpected\n']],
    ] as const) {
      const ran = await own.run(line);
      expect([ran.exitCode, ran.stdout, ran.stderr], line).toEqual(reading);
    }
    expect(calls).toEqual([]);
  });

  // ADR-0618: the whole file is checked before sh starts; a refusal starts no sh process.
  it('a typed sh file is preflighted before sh starts', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({ '/p/bad': '#!/bin/sh\nif false; then umask 022; fi\n' });
    const sh = recording();
    const shell = new Shell({
      cwd: '/p',
      fileSystem,
      execBin: recording().execBin,
      execSh: sh.execBin,
    });
    expect(await shell.run('./bad')).toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining('shell.builtin (/p/bad: line 2: `umask`'),
    });
    expect(sh.calls).toEqual([]);
  });

  // dash 0.5.12: `sh file` opens the file itself; absent (or '') is status 2, a directory reads as empty.
  it('the terminal sh parses its options once: a file starts sh, a line runs, as dash', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({
      '/p/s.sh': 'echo hi\n',
      '/p/sub/keep': '',
      '/p/interp.sh': '#!/bin/sh\necho hi\n',
      '/p/a': '#!/usr/bin/env /p/interp.sh\n',
    });
    const { calls, execBin } = recording();
    const sh = recording();
    const shell = new Shell({ cwd: '/p', fileSystem, execBin, execSh: sh.execBin });
    for (const line of ['sh s.sh a', 'sh -- ./s.sh b', 'env sh s.sh c', './a d', 'sh -x s.sh'])
      expect(await shell.run(line)).toMatchObject({ exitCode: 0, stderr: '' });
    // The kernel hands the interpreter the file as written (Linux, live: `<dir>/interp.sh ./a d`).
    expect(sh.calls).toEqual(['s.sh a', './s.sh b', 's.sh c', '/p/interp.sh ./a d', '-x s.sh']);
    expect(await shell.run('sh absent')).toMatchObject({
      exitCode: 2,
      stderr: 'sh: 0: cannot open absent: No such file\n',
    });
    expect(await shell.run("sh ''")).toMatchObject({
      exitCode: 2,
      stderr: 'sh: 0: cannot open : No such file\n',
    });
    expect(await shell.run('sh sub')).toMatchObject({ exitCode: 0, stdout: '', stderr: '' });
    expect(await shell.run("sh -c 'echo line'")).toMatchObject({ exitCode: 0, stdout: 'line\n' });
    expect((await shell.run('sh -v s.sh')).stderr).toContain('child_process.sh.invocation');
    expect(calls).toEqual([]);
  });

  it("the terminal sh -c line ends on the terminal's cancel and runs on its terminal", async () => {
    const sh = recording();
    const shell = new Shell({ cwd: '/', fileSystem: new MemoryFsSync(), execSh: sh.execBin });
    const seen: unknown[] = [];
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    shell.registerCommand('owned', (_args, ctx) => {
      seen.push([ctx.isTTY, ctx.cols, ctx.rows]);
      started();
      return new Promise<number>((resolve) =>
        ctx.signal?.addEventListener('abort', () => resolve(0), { once: true }),
      );
    });
    const abort = new AbortController();
    const run = shell.run("sh -c 'owned; echo late'", {
      signal: abort.signal,
      awaitAbortSettlement: true,
      isTTY: true,
      cols: 90,
      rows: 30,
    });
    await running;
    abort.abort();
    expect(await run).toMatchObject({ stdout: '', exitCode: 130 });
    expect(seen).toEqual([[true, 90, 30]]);
  });

  // Linux 6.18 + GNU env 9.4: `#!/usr/bin/env NAME=v node` re-runs the file without end (timeout
  // 124); an interpreter the 256-byte buffer cuts is ENOEXEC, dash runs the file as a script.
  it('#! forms Linux cannot finish or runs as a script are named refusals', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({
      '/p/assign': '#!/usr/bin/env NODE_OPTIONS=x node\n',
      '/p/quoted': '#!/usr/bin/env -S node "a b"\n',
      '/p/cut': `#!/usr/bin/${'a'.repeat(300)}\n`,
      '/p/flags': '#!/usr/bin/env -S node -C x\n',
    });
    const shell = new Shell({ cwd: '/p', fileSystem, execBin: recording().execBin });
    for (const [line, member] of [
      ['./assign', 'shell.exec.env-interpreter'],
      ['./quoted', 'shell.exec.env-interpreter'],
      // The terminal runs node options through its `node` command; this one has none.
      ['./flags', 'shell.exec.node-option'],
    ] as const) {
      expect(await shell.run(line)).toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining(member),
      });
    }
  });

  // bash 5.3.9 at a prompt: env's miss 127, its own stop at the absent interpreter 126.
  it('env with a missing program exits 127, an absent interpreter 126, as bash reports them', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({
      '/p/envmiss': '#!/usr/bin/env no-such-prog\n',
      '/p/bad': '#!/no/such/interp\n',
    });
    for (const file of ['/p/envmiss', '/p/bad']) fileSystem.chmodSync(file, 0o755);
    const shell = new Shell({ cwd: '/p', fileSystem, execBin: recording().execBin });
    expect(await shell.run('./envmiss')).toMatchObject({
      exitCode: 127,
      stderr: "/usr/bin/env: 'no-such-prog': No such file or directory\n",
    });
    expect(await shell.run('./bad')).toMatchObject({
      exitCode: 126,
      stderr: './bad: /no/such/interp: bad interpreter: No such file or directory\n',
    });
  });
  // Node 24.16.0 (dash + GNU env): env finds its program on PATH past an absent interpreter
  // (parity child_process/command-identity).
  it('#!/usr/bin/env <program> runs the program found on PATH with the file as its argument', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({
      '/first/tool': '#!/absent/interp\n',
      '/second/tool': NODE_BIN,
      '/p/alias': '#!/usr/bin/env tool\n',
    });
    const { calls, execBin } = recording();
    const env = { PATH: '/first:/second:/usr/local/bin' };
    const shell = new Shell({ cwd: '/p', env, fileSystem, execBin });
    expect(await shell.run('./alias a')).toMatchObject({ exitCode: 0 });
    // node's script is the program env found; the file stays as written (Linux, live: `./alias`).
    expect(calls).toEqual(['/second/tool ./alias a']);
  });

  it('as /bin/sh a PATH search goes past a file whose interpreter is absent; the terminal reports it', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({ '/first/tool': '#!/absent/interp\n', '/second/tool': NODE_BIN });
    for (const file of ['/first/tool', '/second/tool']) fileSystem.chmodSync(file, 0o755);
    const env = { PATH: '/first:/second:/usr/local/bin' };
    const sh = recording();
    const binSh = new Shell({ cwd: '/', env, fileSystem, execBin: sh.execBin, binSh: true });
    expect(await binSh.run('tool')).toMatchObject({ exitCode: 0 });
    expect(sh.calls).toEqual(['/second/tool']);
    const terminal = new Shell({ cwd: '/', env, fileSystem, execBin: recording().execBin });
    // bash 5.3.9: `bash: /first/tool: …`, 126; rifty's terminal leaves out `bash: `.
    expect(await terminal.run('tool')).toMatchObject({
      exitCode: 126,
      stderr: '/first/tool: /absent/interp: bad interpreter: No such file or directory\n',
    });
  });
});

describe('env and an unset PATH (GNU env, dash; parity child_process/sh-env-command)', () => {
  it('env [-i] [-u NAME] [NAME=value]… [command] runs the command with that environment', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({ '/bin/tool': NODE_BIN });
    const seen: Record<string, string>[] = [];
    const shell = new Shell({
      cwd: '/',
      env: { PATH: '/bin', HOME: '/h' },
      fileSystem,
      execBin: async (_path, _args, ctx) => {
        seen.push({ ...ctx.env });
        return 0;
      },
    });
    expect((await shell.run('env -i FOO=1 env')).stdout).toBe('FOO=1\n');
    await shell.run('env -u HOME BAR=2 tool');
    expect(seen).toEqual([{ PWD: '/', PATH: '/bin', BAR: '2' }]);
    expect(await shell.run('env no-such-tool')).toMatchObject({
      exitCode: 127,
      stderr: "env: 'no-such-tool': No such file or directory\n",
    });
    expect((await shell.run('env -u')).exitCode).toBe(125);
    expect((await shell.run('env -u a=b true')).exitCode).toBe(125);
    // env's execvp: its own PATH decides; `cd` is no program; `test` is, and is a gap.
    expect((await shell.run('env PATH=/nowhere echo hi')).exitCode).toBe(127);
    expect((await shell.run('env cd /')).exitCode).toBe(127);
    expect(shell.cwd).toBe('/');
    expect((await shell.run('env echo found')).stdout).toBe('found\n');
    expect(await shell.run('env test 1 = 1')).toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining('shell.builtin'),
    });
    expect(await shell.run('env -C / ls')).toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining('shell.env.option'),
    });
  });

  it("an unset PATH reads dash's default in /bin/sh only, and is not exported", async () => {
    const seen: Record<string, string>[] = [];
    const execBin = recording().execBin;
    const binSh = new Shell({ cwd: '/', env: {}, binSh: true, execBin });
    binSh.registerCommand('node', async (_args, ctx) => {
      seen.push({ ...ctx.env });
      return 0;
    });
    expect((await binSh.run('echo "[$PATH]"')).stdout).toBe(
      '[/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin]\n',
    );
    await binSh.run('node x');
    expect(seen).toEqual([{ PWD: '/' }]);
    expect((await new Shell({ cwd: '/', env: {} }).run('echo "[$PATH]"')).stdout).toBe('[]\n');
  });

  it('#!/usr/bin/env <a command of this shell>: a program for child_process, typed a named refusal', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({ '/p/catself': '#!/usr/bin/env cat\nhi\n' });
    const shell = new Shell({
      cwd: '/p',
      env: { PATH: '/bin' },
      fileSystem,
      execBin: recording().execBin,
    });
    expect(await shell.run('./catself')).toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining('shell.exec.env-command'),
    });
    const lookup = createShellChildCommands({ fileSystem: () => fileSystem }).lookup(
      '/p/catself',
      [],
      { cwd: '/p', env: { PATH: '/usr/bin' }, programs: [] },
    );
    expect(lookup.kind).toBe('program');
  });
});

describe('child_process lookup (execvp)', () => {
  const at = (env: Record<string, string> = {}) => ({
    cwd: '/p',
    env,
    programs: ['node', 'ps', 'kill'],
  });
  const kind = (lookup: ChildCommandLookup) =>
    lookup.kind === 'error' ? lookup.code : lookup.kind;

  it("sh and bash in /bin or /usr/bin run as programs; the shell's commands are named refusals", () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/mine/ls': NODE_BIN });
    const commands = createShellChildCommands({ fileSystem: () => fs });
    expect(kind(commands.lookup('sh', ['-c', 'true'], at()))).toBe('program');
    expect(kind(commands.lookup('/bin/sh', ['-c', 'true'], at()))).toBe('program');
    expect(kind(commands.lookup('/usr/bin/sh', ['-c', 'true'], at()))).toBe('program');
    expect(kind(commands.lookup('bash', ['-c', 'true'], at()))).toBe('program');
    // The shell's own commands, started as programs (parity shell-command-program).
    expect(kind(commands.lookup('echo', ['x'], at()))).toBe('program');
    expect(kind(commands.lookup('git', ['status'], at({ PATH: '/usr/bin' })))).toBe('program');
    // node's install dir holds node alone (parity command-lookup-matrix, node-dir-only).
    expect(kind(commands.lookup('git', ['status'], at({ PATH: '/usr/local/bin' })))).toBe('ENOENT');
    expect(kind(commands.lookup('/usr/bin/env', ['node'], at()))).toBe('program');
    expect(kind(commands.lookup('cd', ['/'], at()))).toBe('ENOENT');
    // A PATH without a program directory finds none; a real file earlier on PATH wins.
    expect(kind(commands.lookup('echo', ['x'], at({ PATH: '/nowhere' })))).toBe('ENOENT');
    expect(kind(commands.lookup('ls', [], at({ PATH: '/mine:/bin' })))).toBe('node');
    // PATH without /bin: execvp finds no sh.
    expect(kind(commands.lookup('sh', ['-c', 'true'], at({ PATH: '/nowhere' })))).toBe('ENOENT');
  });

  // Node 24.16.0 + dash: a directory named like the command alone on PATH is execvp's EACCES
  // (spawn EACCES; dash 127 «Permission denied»; GNU env 126) — parity command-lookup-matrix
  // situation directory-only. In a program dir it shadows this machine's program of that name.
  it('a directory in a program dir shadows its program: EACCES, never the program', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/usr/local/bin/cat/x': '', '/usr/local/bin/node/x': '' });
    const commands = createShellChildCommands({ fileSystem: () => fs });
    const only = at({ PATH: '/usr/local/bin' });
    expect(kind(commands.lookup('cat', [], only))).toBe('EACCES');
    expect(kind(commands.lookup('node', [], only))).toBe('EACCES');
    // A later program dir still has it.
    expect(kind(commands.lookup('node', [], at({ PATH: '/usr/local/bin:/usr/bin' })))).toBe(
      'machine',
    );
    const { execBin } = recording();
    const shell = new Shell({
      cwd: '/',
      env: { PATH: '/usr/local/bin' },
      fileSystem: fs,
      execBin,
      binSh: true,
    });
    const ran = await shell.run('cat');
    expect(ran.exitCode).toBe(127);
    const env = await shell.run('/usr/bin/env cat');
    expect([env.exitCode, env.stderr]).toEqual([126, "env: 'cat': Permission denied\n"]);
  });

  it('sh parses its options once: a file starts sh, other forms refuse by name', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/p/script.sh': '#!/usr/bin/env node\necho "$1"\n' });
    const commands = createShellChildCommands({ fileSystem: () => fs });
    // dash reads the file whatever its `#!`; `$0` as spelled, options before it consumed.
    expect(commands.lookup('sh', ['+', 'script.sh', 'a'], at())).toEqual({
      kind: 'sh',
      run: expect.any(Function),
      argv: ['script.sh', 'a'],
    });
    expect(commands.lookup('sh', ['-e', 'script.sh', 'a'], at())).toEqual({
      kind: 'sh',
      run: expect.any(Function),
      argv: ['-e', 'script.sh', 'a'],
    });
    for (const args of [['-vc', 'echo $0', 'name'], [], ['-s', 'script.sh']]) {
      const lookup = commands.lookup('sh', args, at());
      expect(lookup.kind === 'refusal' && lookup.error.message).toMatch(
        /child_process\.sh\.invocation/,
      );
    }
  });

  it('PATH hits by #! line; a directory is EACCES, the search goes on', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/a/tool/inner': '',
      '/b/tool': NODE_BIN,
      '/c/only-dir/x': '',
      '/b/script': 'echo hi\n',
      '/b/bad': '#!/no/such\n',
      '/d/bad': NODE_BIN,
    });
    const commands = createShellChildCommands({ fileSystem: () => fs });
    // A `#!…node` file is `node <file>` itself, in the process's cwd: one process, as `execve`.
    expect(commands.lookup('tool', ['x'], at({ PATH: '/a:/b:/usr/local/bin' }))).toEqual({
      kind: 'node',
      argv: ['/b/tool', 'x'],
      cwd: '/p',
    });
    // execvp: an interpreter this machine lacks is execve's ENOENT; the search goes on.
    expect(kind(commands.lookup('bad', [], at({ PATH: '/b:/d:/usr/local/bin' })))).toBe('node');
    expect(kind(commands.lookup('only-dir', [], at({ PATH: '/c' })))).toBe('EACCES');
    expect(commands.lookup('script', [], at({ PATH: '/b' }))).toEqual({
      kind: 'sh',
      run: expect.any(Function),
      argv: ['/b/script'],
    });
    expect(kind(commands.lookup('bad', [], at({ PATH: '/b' })))).toBe('ENOENT');
    expect(kind(commands.lookup('./missing', [], at()))).toBe('ENOENT');
    // `#!/usr/bin/env tool`: env's own PATH search, the file as the program's argument.
    fs.loadFixture({ '/e/alias': '#!/usr/bin/env tool\n' });
    expect(commands.lookup('/e/alias', ['x'], at({ PATH: '/a:/b:/usr/local/bin' }))).toEqual({
      kind: 'node',
      argv: ['/b/tool', '/e/alias', 'x'],
      cwd: '/p',
    });
  });

  // Node 24.16.0 (dash): `exec('sh s.sh')` runs the script; rifty's sh names its gap, never 127.
  it('sh in the line is the executor again: a form it refuses fails loudly by name', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/p/s.sh': '#!/bin/sh\necho hi\n' });
    const commands = createShellChildCommands({ fileSystem: () => fs });
    for (const line of ['sh -v s.sh', '/bin/sh -v s.sh']) {
      const lookup = commands.lookup('sh', ['-c', line], at());
      if (lookup.kind !== 'program') throw new Error('expected a program');
      let err = '';
      const exit = await lookup.run({
        cwd: '/p',
        env: {},
        stdout: { write: () => {} },
        stderr: {
          write: (chunk) => {
            err += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
          },
        },
        programs: [],
        // As runtime-js's spawn: a refused lookup throws its error.
        spawn: async (file, argv) => {
          const found = commands.lookup(file, argv, at());
          if (found.kind === 'refusal') throw found.error;
          throw new Error(`unexpected ${found.kind}`);
        },
      });
      expect(exit).toEqual({ code: 1, signal: null });
      expect(err).toContain('child_process.sh.invocation');
    }
  });

  it('sh -c runs the line in a fresh shell with the given cwd and env', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/p/f.txt': 'content\n' });
    const commands = createShellChildCommands({ fileSystem: () => fs });
    const lookup = commands.lookup('sh', ['-c', 'cat f.txt && echo $X; true && false'], at());
    if (lookup.kind !== 'program') throw new Error('expected a program');
    let out = '';
    const exit = await lookup.run({
      cwd: '/p',
      env: { X: 'x-value' },
      stdout: {
        write: (chunk) => {
          out += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
        },
      },
      stderr: { write: () => {} },
      programs: [],
      spawn: async () => {
        throw new Error('no child in this line');
      },
    });
    expect(out).toBe('content\nx-value\n');
    expect(exit).toEqual({ code: 1, signal: null });
  });
});

describe('external npm tools follow the invocation PATH', () => {
  const env = { PATH: '/bin:/usr/local/bin' };
  const fileSystem = new MemoryFsSync();
  fileSystem.loadFixture({
    '/p/script': '#!/usr/bin/env npx\n',
    '/usr/local/bin/npx': NODE_BIN,
    '/custom/npx': NODE_BIN,
  });
  // Programs as installed: `which` names a file with its execute bit.
  for (const file of ['/p/script', '/usr/local/bin/npx', '/custom/npx'])
    fileSystem.chmodSync(file, 0o755);

  it('which in sh uses the unexported default PATH unless overridden', async () => {
    const shell = new Shell({ cwd: '/p', env: {}, binSh: true, fileSystem, externalNpx: true });
    expect(await shell.run('which npx')).toMatchObject({ stdout: '/usr/local/bin/npx\n' });
    expect(await shell.run('PATH=/bin which npx')).toMatchObject({ exitCode: 1 });
    expect(shell.envSnapshot()).not.toHaveProperty('PATH');
  });

  it('which follows an inline PATH for that invocation only', async () => {
    const shell = new Shell({ cwd: '/p', env, fileSystem, externalNpx: true });
    expect(await shell.run('PATH=/custom which npx')).toMatchObject({ stdout: '/custom/npx\n' });
    expect(await shell.run('which npx')).toMatchObject({ stdout: '/usr/local/bin/npx\n' });
    expect(await shell.run('PATH=/bin which npx')).toMatchObject({ exitCode: 1, stdout: '' });
  });

  it.each(['./script', 'env ./script'])(
    '%s skips an absent builtin before the npx file',
    async (line) => {
      const { calls, execBin } = recording();
      const shell = new Shell({ cwd: '/p', env, fileSystem, externalNpx: true, execBin });
      expect((await shell.run(line)).exitCode).toBe(0);
      expect(calls).toEqual(['/usr/local/bin/npx ./script']);
    },
  );

  it('a child uses the same interpreter lookup without changing builtin mode', () => {
    const at = { cwd: '/p', env, programs: ['node'] };
    const lookup = (external: boolean) =>
      createShellChildCommands({
        fileSystem: () => fileSystem,
        externalNpx: () => external,
      }).lookup('./script', [], at);
    expect(lookup(false).kind).toBe('program');
    expect(lookup(true)).toEqual({
      kind: 'node',
      argv: ['/usr/local/bin/npx', './script'],
      cwd: '/p',
    });
  });
});

// A typed line's, `env`'s and `#!/usr/bin/env`'s lookup walks as execve walks (`reach`), and the
// program sees the pathname as written: dash 0.5.12's reading, live.
describe.runIf(process.platform === 'linux')('the typed line looks up physically, as dash', () => {
  const FILES: Record<string, string> = {
    'node_modules/.bin/a': '#!/bin/sh\necho "a:$0"\n',
    'sub/t2': '#!/bin/sh\necho "t2:$0"\n',
    'sub/inner/.keep': '',
    e: '#!/usr/bin/env ./deep/../t2\n',
  };
  const LINKS: Record<string, string> = { bin: 'node_modules/.bin', deep: 'sub/inner' };
  it.each([
    ['a', 'bin:/usr/bin:/bin', [0, 'a:bin/a\n']],
    ['a', 'bin/../.bin:/usr/bin:/bin', [0, 'a:bin/../.bin/a\n']],
    // Declared: the terminal reports a file as a directory as bash does (126 `Not a directory`).
    ['./node_modules/.bin/a/', '/usr/bin:/bin', [127, ''], false, [126, '']],
    ['./e', '/usr/bin:/bin', [0, 't2:./deep/../t2\n']],
    ['env PATH=bin:/usr/bin:/bin a', '/usr/bin:/bin', [0, 'a:bin/a\n']],
    // child_process's `sh -c` line: PATH only, no upward `.bin`.
    ['a', 'bin/../.bin:/usr/bin:/bin', [0, 'a:bin/../.bin/a\n'], true],
  ])('%s with PATH %s', async (line, path, theirs, binSh = false, declared = undefined) => {
    const cwd = mkdtempSync(join(tmpdir(), 'rifty-typed-'));
    const memory = new MemoryFsSync();
    const fs = linkView(memory);
    try {
      for (const [file, text] of Object.entries(FILES)) {
        mkdirSync(dirname(join(cwd, file)), { recursive: true });
        fs.mkdirSync(dirname(join(cwd, file)), { recursive: true });
        writeFileSync(join(cwd, file), text, { mode: 0o755 });
        fs.writeFileSync(join(cwd, file), new TextEncoder().encode(text), 0o755);
      }
      for (const [link, target] of Object.entries(LINKS)) {
        symlinkSync(target, join(cwd, link));
        fs.symlinkSync(target, join(cwd, link));
      }
      const r = spawnSync('/bin/dash', ['-c', line], {
        cwd,
        env: { PATH: path },
        encoding: 'utf8',
      });
      expect([r.status, r.stdout]).toEqual(theirs);
      let stdout = '';
      const shell = new Shell({
        cwd,
        env: { PATH: path },
        fileSystem: fs,
        execBin: recording().execBin,
        // The sh process: rifty's executor on the file, as the Worker runs it.
        execSh: async (zero, args, ctx) => {
          const [code, out] = await shProcess(memory, [zero, ...args], ctx);
          stdout += out;
          return code ?? 1;
        },
        binSh,
      });
      const { exitCode } = await shell.run(line);
      expect([exitCode, stdout]).toEqual(declared ?? [r.status, r.stdout]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

// `which` prints a `PATH` hit as found, `./name` for an empty entry: which (debianutils), live.
describe.runIf(process.platform === 'linux')('which prints the PATH hit as which does', () => {
  it.each([
    ['a', 'bin:/usr/bin:/bin'],
    ['a', 'bin/:/usr/bin:/bin'],
    ['e', ':/usr/bin:/bin'],
    ['e', '.:/usr/bin:/bin'],
  ])('which %s with PATH %s', async (name, path) => {
    const cwd = mkdtempSync(join(tmpdir(), 'rifty-which-'));
    const fs = linkView(new MemoryFsSync());
    try {
      for (const file of ['node_modules/.bin/a', 'e']) {
        mkdirSync(dirname(join(cwd, file)), { recursive: true });
        fs.mkdirSync(dirname(join(cwd, file)), { recursive: true });
        writeFileSync(join(cwd, file), '#!/bin/sh\n', { mode: 0o755 });
        fs.writeFileSync(join(cwd, file), new TextEncoder().encode('#!/bin/sh\n'), 0o755);
      }
      symlinkSync('node_modules/.bin', join(cwd, 'bin'));
      fs.symlinkSync('node_modules/.bin', join(cwd, 'bin'));
      const r = spawnSync('/usr/bin/which', [name], { cwd, env: { PATH: path }, encoding: 'utf8' });
      const shell = new Shell({ cwd, env: { PATH: path }, fileSystem: fs });
      const { exitCode, stdout } = await shell.run(`which ${name}`);
      expect([exitCode, stdout]).toEqual([r.status, r.stdout]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
