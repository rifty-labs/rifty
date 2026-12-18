import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// ADR-0618 acceptance, COI Workbench: a `#!/bin/sh` pnpm launcher (cmd-shim text, unchanged) started
// by the terminal (path, bare name), `npm run` (`sh -c`) and child_process.spawn runs as under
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

const PARENT = `const c = require('node:child_process').spawn('./node_modules/.bin/tool', ['x', 'two words', '']);
let out = '';
c.stdout.on('data', (b) => { out += b; });
c.on('close', (code, signal) => {
  const r = JSON.parse(out);
  console.log(JSON.stringify({ ...r, pid: r.pid === c.pid, ppid: r.ppid === process.pid, code, signal }));
});
c.stdin.end(Buffer.from([0, 65, 255, 10]));
`;

const files = (root: string): Record<string, string> => ({
  'package.json': `${JSON.stringify({ name: 'sh-files', private: true, scripts: { probe: 'tool a "b c" <empty; echo "status $?"' } })}\n`,
  empty: '',
  'parent.cjs': PARENT,
  'node_modules/tool/cli.cjs': CLI,
  'node_modules/.bin/tool': launcher(root),
});

const LINES = [
  './node_modules/.bin/tool a "b c" <empty; echo "status $?"',
  'tool a "b c" <empty; echo "status $?"',
  'npm run probe',
  'node parent.cjs',
];

/** The JSON and status lines a run printed; the terminal's own pids are not compared. */
function observed(line: string, out: string): unknown[] {
  return out
    .split('\n')
    .filter((l) => l.startsWith('{') || l.startsWith('status '))
    .map((l) => {
      if (!l.startsWith('{')) return l;
      const row = JSON.parse(l) as Record<string, unknown>;
      if (line === 'node parent.cjs') return row;
      const { pid: _pid, ppid: _ppid, ...rest } = row;
      return rest;
    });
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
      const out = execFileSync('/bin/sh', ['-c', line], { cwd: root, env, encoding: 'utf8' });
      expected.push(observed(line, out));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  expect(expected[3], 'Node: the exec is the spawned process').toMatchObject([
    { pid: true, ppid: true, stdin: '0041ff0a', code: 3, signal: null },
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
    const chmod = await execLine(page, 'chmod +x node_modules/.bin/tool');
    expect(chmod.exit, chmod.out).toBe(0);
    for (const [index, line] of LINES.entries()) {
      const run = await execLine(page, line);
      expect.soft(observed(line, run.out), `${line}\n${run.out}`).toEqual(expected[index]);
    }
  } finally {
    await closeOwner(page);
  }
});
