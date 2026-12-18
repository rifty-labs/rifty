import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

// ADR-0618 acceptance, COI Workbench: pnpm 11.5.2 sh launchers (cmd-shim text, unchanged) started
// by the terminal (path, bare name, `sh file`), `npm run`, and child_process.spawn (the file,
// `sh file`, a `sh -c` line) run as under Linux dash + Node: a top-level `exec` makes the same
// process node or another sh file. Oracle: the same files and lines on this machine (`/bin/sh` =
// dash). What rifty refuses is refused by name, nothing of the refused command run.

const HEAD = [
  '#!/bin/sh',
  `basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")`,
  '',
  'case `uname` in',
  '    *CYGWIN*|*MINGW*|*MSYS*)',
  '        if command -v cygpath > /dev/null 2>&1; then',
  '            basedir=`cygpath -w "$basedir"`',
  '        fi',
  '    ;;',
  'esac',
  '',
];

/** cmd-shim's sh launcher as pnpm 11.5.2 writes it for `../tool/<bin>`: `n` (a node file), `a` (a `#!/bin/sh` file), `d` (no `#!`), `w` (`env -S node --no-warnings`). */
function launcher(root: string, form: 'n' | 'a' | 'd' | 'w', bin: string): string {
  const target = `"$basedir/../tool/${bin}"`;
  const paths = `${root}/node_modules/tool/node_modules:${root}/node_modules/.pnpm/node_modules`;
  const exec = (program: string, args: string) => [
    `if [ -x "$basedir/${program}" ]; then`,
    `  exec "$basedir/${program}"  ${args}${target} "$@"`,
    'else',
    `  exec ${program}  ${args}${target} "$@"`,
    'fi',
  ];
  const body =
    form === 'd'
      ? [`exec ${target}   "$@"`, 'exit $?']
      : form === 'a'
        ? exec('/bin/sh', '')
        : exec('node', form === 'w' ? '--no-warnings ' : '');
  return [
    ...HEAD,
    'if [ -z "$NODE_PATH" ]; then',
    `  export NODE_PATH="${paths}"`,
    'else',
    `  export NODE_PATH="${paths}:$NODE_PATH"`,
    'fi',
    ...body,
    `# cmd-shim-target=${root}/node_modules/tool/${bin}`,
    '',
  ].join('\n');
}

const CLI = `const path = require('node:path');
const chunks = [];
process.stderr.write('reading\\n');
process.stdin.on('data', (b) => chunks.push(b)).on('end', () => {
  const rel = (p) => path.relative(process.cwd(), p);
  console.log(JSON.stringify({
    args: process.argv.slice(2),
    entry: rel(process.argv[1]),
    nodePath: (process.env.NODE_PATH ?? '').split(':').map(rel),
    stdin: Buffer.concat(chunks).toString('hex'),
    pid: process.pid,
    ppid: process.ppid,
  }));
  process.exitCode = 3;
});
`;

/** `child_process.spawn` of the launcher: directly, `sh <file>`, or a `sh -c` line. */
const PARENT = `const { spawn } = require('node:child_process');
const mode = process.argv[2];
const args = ['x', 'two words', ''];
const c =
  mode === 'sh-c'
    ? spawn('sh', ['-c', "./node_modules/.bin/tool x 'two words' ''"])
    : mode === 'sh-file'
      ? spawn('sh', ['./node_modules/.bin/tool', ...args])
      : spawn('./node_modules/.bin/tool', args);
let out = '';
let err = '';
c.stdout.on('data', (b) => { out += b; });
c.stderr.on('data', (b) => { err += b; });
c.on('close', (code, signal) => {
  const { pid, ppid, ...r } = JSON.parse(out);
  // A sh -c line is a shell process of its own (dash execs its last command): ids not compared.
  const ids = mode === 'sh-c' ? {} : { pid: pid === c.pid, ppid: ppid === process.pid };
  console.log(JSON.stringify({ ...r, ...ids, err, code, signal }));
});
c.stdin.end(Buffer.from([0, 65, 255, 10]));
`;

/**
 * A preflight refusal as a spawning program sees it: execa (pnpm's) catches a synchronous
 * `spawn` throw and carries it on `new ChildProcess()`; `spawnSync` and `execFile` too.
 */
const REFUSED = `const cp = require('node:child_process');
const seen = {};
try {
  cp.spawn('./refused.sh', []);
  seen.spawn = 'started';
} catch (error) {
  const carrier = new cp.ChildProcess();
  seen.spawn = [error.message, carrier.pid === undefined];
}
try {
  const r = cp.spawnSync('./refused.sh');
  seen.spawnSync = r.error ? r.error.message : 'status ' + r.status;
} catch (error) {
  seen.spawnSync = error.message;
}
const done = (message) => {
  seen.execFile = message;
  console.log(JSON.stringify(seen));
};
try {
  cp.execFile('./refused.sh', (error) => done(error ? error.message : 'ran'));
} catch (error) {
  done(error.message);
}
`;

const EXECUTABLE = [
  'node_modules/.bin/tool',
  'node_modules/.bin/a',
  'node_modules/.bin/d',
  'node_modules/.bin/w',
  'node_modules/.bin/gone',
  'node_modules/tool/a',
  'node_modules/tool/d',
  'node_modules/tool/w',
  'exec-direct.sh',
  'exec-bare.sh',
  'reach.sh',
  'refused.sh',
  'canonical.sh',
];

const files = (root: string): Record<string, string> => ({
  'package.json': `${JSON.stringify({ name: 'sh-files', private: true, scripts: { probe: 'tool a "b c" <empty' } })}\n`,
  empty: '',
  'parent.cjs': PARENT,
  'node_modules/tool/cli.cjs': CLI,
  'node_modules/tool/a': '#!/bin/sh\necho "a:$0:" "$@"\n',
  'node_modules/tool/d': 'echo "d:$0:" "$@"\n',
  'node_modules/tool/w': `#!/usr/bin/env -S node --no-warnings\nconsole.log('w');\n`,
  'node_modules/.bin/tool': launcher(root, 'n', 'cli.cjs'),
  'node_modules/.bin/a': launcher(root, 'a', 'a'),
  'node_modules/.bin/d': launcher(root, 'd', 'd'),
  'node_modules/.bin/w': launcher(root, 'w', 'w'),
  // A launcher whose sh target is gone: sh's own diagnostic after the exec.
  'node_modules/.bin/gone': launcher(root, 'a', 'gone'),
  'exec-direct.sh': '#!/bin/sh\necho early\nexec ./node_modules/tool/w\n',
  'exec-bare.sh': '#!/bin/sh\necho early\nexec node\n',
  'reach.sh': '#!/bin/sh\necho early\ncat empty\necho late\n',
  'refused.sh': '#!/bin/sh\necho early\nprintf x\n',
  // An exec target judged by its canonical path: `/bin//sh -c` is `sh -c`.
  'canonical.sh': '#!/bin/sh\necho early\ns=/bin//sh\nexec "$s" -c "echo line"\n',
  'refused.cjs': REFUSED,
});

// Terminal path, bare name and `sh file`; the Workbench's `npm run` (its terminal shell runs the
// script line); child_process.spawn of the file, of `sh file` and of a `sh -c` line; piped stdin
// after the launcher's own pipes; pnpm's `#!/bin/sh` and no-`#!` targets; a gone sh target.
const LINES = [
  './node_modules/.bin/tool a "b c" <empty',
  'tool a "b c" <empty',
  'sh ./node_modules/.bin/tool a "b c" <empty',
  'npm run probe',
  'node parent.cjs file',
  'node parent.cjs sh-file',
  'node parent.cjs sh-c',
  'echo piped | tool p',
  './node_modules/.bin/a x "y z"',
  'd x "y z"',
  './node_modules/.bin/gone x',
];

/** Refused by name: earlier output stands, the refused command has no effect, a failure status. */
const REFUSALS: readonly (readonly [string, string, string])[] = [
  ['./node_modules/.bin/w x', 'child_process.sh.exec-node-option', ''],
  ['./exec-direct.sh', 'child_process.sh.exec-node-option', 'early\n'],
  ['./exec-bare.sh <empty', 'child_process.sh.exec', 'early\n'],
  ['./reach.sh', 'shell.script.external-command', 'early\n'],
  ['./canonical.sh', 'shell.script.exec', 'early\n'],
];

interface Run {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
}

/** A run's output: the terminal's own pids dropped; `\r\n` as `\n` (the terminal's output mode). */
function observed(line: string, run: Run, root: string) {
  const text = (s: string) => s.replaceAll('\r\n', '\n').replaceAll(root, '<root>');
  const stdout = text(run.stdout)
    .split('\n')
    .map((l) => {
      if (!l.startsWith('{')) return l;
      const row = JSON.parse(l) as Record<string, unknown>;
      if (line.startsWith('node parent.cjs')) return row;
      const { pid: _pid, ppid: _ppid, ...rest } = row;
      return rest;
    });
  return { stdout, stderr: text(run.stderr), status: run.status };
}

/** One line on a fresh project terminal; `input` typed once the program says it is reading. */
function terminalRun(page: Page, line: string, input?: string): Promise<Run> {
  return page.evaluate(
    async ({ url, line, input }) => {
      const fixture = await import(/* @vite-ignore */ url);
      const terminal = fixture.currentProject().terminals.open();
      let stdout = '';
      let stderr = '';
      let typed = false;
      const detach = terminal.attach((chunk: string, stream: string) => {
        if (stream === 'stdout') stdout += chunk;
        else stderr += chunk;
        if (input !== undefined && !typed && stderr.includes('reading')) {
          typed = true;
          void terminal.write(input).then(() => terminal.end());
        }
      });
      try {
        const exit = await terminal.run(line).exited;
        return { stdout, stderr, status: exit.code };
      } finally {
        detach();
        await terminal.close();
      }
    },
    { url: sealedWorkbenchFixtureUrl, line, input },
  );
}

test('pnpm sh launchers run as under dash and Node on every start route (COI Workbench)', async ({
  page,
}) => {
  test.setTimeout(420_000);
  const root = mkdtempSync(join(tmpdir(), 'rifty-sh-files-'));
  const expected: ReturnType<typeof observed>[] = [];
  let typed: ReturnType<typeof observed>;
  try {
    for (const [path, text] of Object.entries(files(root))) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    for (const path of EXECUTABLE) chmodSync(join(root, path), 0o755);
    const nodeDir = dirname(process.execPath);
    const env = { PATH: `${nodeDir}:${root}/node_modules/.bin:/usr/bin:/bin` };
    const oracle = (line: string, input = '') => {
      const run = spawnSync('/bin/sh', ['-c', line], { cwd: root, env, encoding: 'utf8', input });
      return observed(line, { stdout: run.stdout, stderr: run.stderr, status: run.status }, root);
    };
    for (const line of LINES) {
      const row = oracle(line);
      if (line === 'npm run probe') {
        // npm's script banner around the command (blank, `> probe`, blank): rifty prints the
        // command line only (backlog/npm-client/npm-run-script-banner); excluded, nothing else.
        const [blank, event, command, after, ...rest] = row.stdout;
        expect([blank, event, after]).toEqual(['', '> probe', '']);
        row.stdout = [command!, ...rest];
      }
      expected.push(row);
    }
    typed = oracle('tool i', 'typed\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  for (const index of [4, 5])
    expect(expected[index]!.stdout[0], 'Node: the exec is the spawned process').toMatchObject({
      pid: true,
      ppid: true,
      stdin: '0041ff0a',
      err: 'reading\n',
      code: 3,
      signal: null,
    });
  expect(expected[7]!.stdout[0], 'piped stdin reaches node whole').toMatchObject({
    stdin: Buffer.from('piped\n').toString('hex'),
  });

  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-sh-script-files',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    // `node` needs the package-tree readiness stamp that an install publishes.
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    for (const [path, text] of Object.entries(files('/home/project')))
      await writeOwnerFile(page, `/scratch/${path}`, text);
    // The execute bit as a program sets it (the terminal has no chmod).
    const mode = await execLine(
      page,
      `node -e "for (const p of ${JSON.stringify(EXECUTABLE).replaceAll('"', "'")}) require('fs').chmodSync(p, 0o755)"`,
    );
    expect(mode.exit, mode.out).toBe(0);
    for (const [index, line] of LINES.entries()) {
      const run = await terminalRun(page, line);
      expect
        .soft(observed(line, run, '/home/project'), `${line}\n${JSON.stringify(run)}`)
        .toEqual(expected[index]);
    }
    // The terminal's input after the exec: the script never read it, node does.
    const run = await terminalRun(page, 'tool i', 'typed\n');
    expect.soft(observed('tool i', run, '/home/project'), JSON.stringify(run)).toEqual(typed!);
    for (const [line, feature, early] of REFUSALS) {
      const refused = await terminalRun(page, line);
      expect.soft(refused.stdout.replaceAll('\r\n', '\n'), line).toBe(early);
      expect.soft(refused.stderr, line).toContain(feature);
      expect.soft(refused.status, line).not.toBe(0);
    }
    // No TypeError in place of the name, nothing of the file run (no `early`).
    const spawned = await terminalRun(page, 'node refused.cjs');
    const seen = JSON.parse(spawned.stdout) as Record<string, unknown>;
    const name = expect.stringContaining('shell.script.builtin');
    expect.soft(seen, JSON.stringify(spawned)).toEqual({
      spawn: [name, true],
      spawnSync: name,
      execFile: name,
    });
    expect.soft(spawned.status, JSON.stringify(spawned)).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
