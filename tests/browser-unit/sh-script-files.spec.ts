import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// ADR-0618 acceptance, COI Workbench: a `#!/bin/sh` pnpm launcher (cmd-shim text, unchanged) started
// by the terminal (path, bare name, `sh file`), `npm run`, and child_process.spawn (the file,
// `sh file`, a `sh -c` line) runs as under
// Linux dash + Node: its top-level `exec node` becomes the same process. Oracle: the same files and
// lines on this machine (`/bin/sh` = dash).

/** cmd-shim's sh launcher as pnpm 11.5.2 writes it, for a project at `root`. */
const launcher = (root: string) =>
  [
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
    'if [ -z "$NODE_PATH" ]; then',
    `  export NODE_PATH="${root}/node_modules/tool/node_modules:${root}/node_modules/.pnpm/node_modules"`,
    'else',
    `  export NODE_PATH="${root}/node_modules/tool/node_modules:${root}/node_modules/.pnpm/node_modules:$NODE_PATH"`,
    'fi',
    'if [ -x "$basedir/node" ]; then',
    '  exec "$basedir/node"  "$basedir/../tool/cli.cjs" "$@"',
    'else',
    '  exec node  "$basedir/../tool/cli.cjs" "$@"',
    'fi',
    `# cmd-shim-target=${root}/node_modules/tool/cli.cjs`,
    '',
  ].join('\n');

const CLI = `const path = require('node:path');
const chunks = [];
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
c.stdout.on('data', (b) => { out += b; });
c.on('close', (code, signal) => {
  const { pid, ppid, ...r } = JSON.parse(out);
  // A sh -c line is a shell process of its own (dash execs its last command): ids not compared.
  const ids = mode === 'sh-c' ? {} : { pid: pid === c.pid, ppid: ppid === process.pid };
  console.log(JSON.stringify({ ...r, ...ids, code, signal }));
});
c.stdin.end(Buffer.from([0, 65, 255, 10]));
`;

const files = (root: string): Record<string, string> => ({
  'package.json': `${JSON.stringify({ name: 'sh-files', private: true, scripts: { probe: 'tool a "b c" <empty' } })}\n`,
  empty: '',
  'parent.cjs': PARENT,
  'node_modules/tool/cli.cjs': CLI,
  'node_modules/.bin/tool': launcher(root),
});

// Terminal path, bare name and `sh file`; the Workbench's `npm run` (its terminal shell runs the
// script line); child_process.spawn of the file, of `sh file` and of a `sh -c` line.
const LINES = [
  './node_modules/.bin/tool a "b c" <empty',
  'tool a "b c" <empty',
  'sh ./node_modules/.bin/tool a "b c" <empty',
  'npm run probe',
  'node parent.cjs file',
  'node parent.cjs sh-file',
  'node parent.cjs sh-c',
];

/** The JSON lines a run printed and its status; the terminal's own pids are not compared. */
function observed(line: string, out: string, status: number | null): unknown[] {
  const rows = out
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => {
      const row = JSON.parse(l) as Record<string, unknown>;
      if (line.startsWith('node parent.cjs')) return row;
      const { pid: _pid, ppid: _ppid, ...rest } = row;
      return rest;
    });
  return [...rows, `status ${status}`];
}

test('pnpm sh launchers run as under dash and Node on every start route (COI Workbench)', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const root = mkdtempSync(join(tmpdir(), 'rifty-sh-files-'));
  const expected: unknown[][] = [];
  try {
    for (const [path, text] of Object.entries(files(root))) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    chmodSync(join(root, 'node_modules/.bin/tool'), 0o755);
    const nodeDir = dirname(process.execPath);
    const env = { PATH: `${nodeDir}:${root}/node_modules/.bin:/usr/bin:/bin` };
    for (const line of LINES) {
      const run = spawnSync('/bin/sh', ['-c', line], { cwd: root, env, encoding: 'utf8' });
      expected.push(observed(line, run.stdout, run.status));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  for (const index of [4, 5])
    expect(expected[index], 'Node: the exec is the spawned process').toMatchObject([
      { pid: true, ppid: true, stdin: '0041ff0a', code: 3, signal: null },
      'status 0',
    ]);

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
      `node -e "require('fs').chmodSync('node_modules/.bin/tool', 0o755)"`,
    );
    expect(mode.exit, mode.out).toBe(0);
    for (const [index, line] of LINES.entries()) {
      const run = await execLine(page, line);
      expect
        .soft(observed(line, run.out, run.exit), `${line}\n${run.out}`)
        .toEqual(expected[index]);
    }
  } finally {
    await closeOwner(page);
  }
});
