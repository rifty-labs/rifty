import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import { WASI_POLL_JS } from '../../tools/node-parity-runner/cases/wasi/poll-guest.ts';
import { terminalLineSync } from '../fixtures/terminal-oracle.ts';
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

/** cmd-shim's sh launcher as pnpm 11.5.2 writes it for `<to>/<bin>` (default `../tool`): `n` (a node file), `a` (a `#!/bin/sh` file), `d` (no `#!`), `w` (`env -S node --no-warnings`). */
function launcher(root: string, form: 'n' | 'a' | 'd' | 'w', bin: string, to = '../tool'): string {
  const target = `"$basedir/${to}/${bin}"`;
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

/** `child_process.spawn(file, args)` with `PATH` = `<path>:$PATH` (`-`: inherited). */
const SPAWN_PATH = `const { spawn } = require('node:child_process');
const [path, file, ...args] = process.argv.slice(2);
const env = path === '-' ? process.env : { ...process.env, PATH: path + ':' + process.env.PATH };
const c = spawn(file, args, { env });
let out = '';
let err = '';
c.stdout.on('data', (b) => { out += b; });
c.stderr.on('data', (b) => { err += b; });
c.on('error', (e) => console.log(JSON.stringify({ error: e.code })));
c.on('close', (code, signal) => console.log(JSON.stringify({ out, err, code, signal })));
c.stdin.end();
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

// pnpm's isolated layout (as pnpm 11.5.2 makes it): packages in the store, `node_modules/<pkg>`
// links into it, a package's own `node_modules/.bin` launchers reaching a dependency by
// `$basedir/../../../../../<dep>` (physical `..` through the links); and a `bin → node_modules/.bin` link.
const STORE = 'node_modules/.pnpm/st@1.0.0/node_modules';
const APP = 'node_modules/.pnpm/app@1.0.0/node_modules/app';
const LINKS: Readonly<Record<string, string>> = {
  'node_modules/st': '.pnpm/st@1.0.0/node_modules/st',
  'node_modules/app': '.pnpm/app@1.0.0/node_modules/app',
  'node_modules/.pnpm/app@1.0.0/node_modules/st': '../../st@1.0.0/node_modules/st',
  bin: 'node_modules/.bin',
  lnk: 'real/dir',
};
const TO_STORE = '../../../../../st@1.0.0/node_modules/st';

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
  'short.sh',
  'poll.sh',
  'exec-bare.sh',
  'reach.sh',
  'option.sh',
  'node_modules/npm/bin/node-gyp-bin/node-gyp',
  'refused.sh',
  'canonical.sh',
  `${STORE}/st/a`,
  `${STORE}/st/d`,
  `${APP}/node_modules/.bin/sa`,
  `${APP}/node_modules/.bin/sd`,
  'real/dir/x.sh',
  'left.sh',
  'log.sh',
  'stay.sh',
  'end.sh',
  'programs.sh',
  '.husky/_/pre-commit',
];

const files = (root: string): Record<string, string> => ({
  'package.json': `${JSON.stringify({ name: 'sh-files', private: true, scripts: { probe: 'tool a "b c" <empty' } })}\n`,
  empty: '',
  'parent.cjs': PARENT,
  'node_modules/tool/cli.cjs': CLI,
  'node_modules/tool/a': '#!/bin/sh\necho "a:$0:" "$@"\n',
  'node_modules/tool/d': 'echo "d:$0:" "$@"\n',
  'node_modules/tool/w': `#!/usr/bin/env -S node --no-warnings\nconsole.log('w', process.execArgv, process.argv.slice(2));\n`,
  'node_modules/.bin/tool': launcher(root, 'n', 'cli.cjs'),
  'node_modules/.bin/a': launcher(root, 'a', 'a'),
  'node_modules/.bin/d': launcher(root, 'd', 'd'),
  'node_modules/.bin/w': launcher(root, 'w', 'w'),
  // A launcher whose sh target is gone: sh's own diagnostic after the exec.
  'node_modules/.bin/gone': launcher(root, 'a', 'gone'),
  'short.sh': '#!/bin/sh\nnode short.cjs\nsh -c "node short.cjs"\ncat\n',
  'short.cjs': "const b = Buffer.alloc(1); console.log(require('fs').readSync(0, b), String(b));\n",
  digits: '1234\n',
  // A `node:wasi` guest polls fd 0 and takes nothing: `cat` has it all.
  'poll.sh': '#!/bin/sh\nnode poll.cjs\ncat\n',
  'poll.cjs': `${WASI_POLL_JS}console.log("POLLED:"+poll([{read:0}])[1][3]);`,
  'exec-direct.sh': '#!/bin/sh\necho early\nexec ./node_modules/tool/w x\n',
  'exec-bare.sh': '#!/bin/sh\necho early\nexec node\n',
  'reach.sh': '#!/bin/sh\necho early\ncat empty\necho late\n',
  script: 'console.log("on stdin")\n',
  'option.sh': '#!/bin/sh -e\necho "$0"\nfalse\necho never\n',
  // npm 11's, unchanged.
  'node_modules/npm/bin/node-gyp-bin/node-gyp': `#!/usr/bin/env sh
if [ "x$npm_config_node_gyp" = "x" ]; then
  node "\`dirname "$0"\`/../../node_modules/node-gyp/bin/node-gyp.js" "$@"
else
  "$npm_config_node_gyp" "$@"
fi
`,
  'node_modules/npm/node_modules/node-gyp/bin/node-gyp.js':
    "console.log('gyp', process.argv.slice(2));\n",
  'refused.sh': '#!/bin/sh\necho early\numask 022\n',
  // Programs of the script share its fd 0: each reads what it reads, the rest is the next one's.
  'left.sh': `#!/bin/sh
node -e "const b = Buffer.alloc(4); console.log(require('fs').readSync(0, b), String(b))"
true
read line
echo "line $line"
node ahead.cjs </dev/null
cat
exec node cli.cjs "$@"
`,
  'ahead.cjs':
    "process.stdin.on('data', (b) => console.log('data ' + b)).on('end', () => console.log('end'));\n",
  'cli.cjs': "console.log(process.argv.slice(2), require('fs').readFileSync(0, 'utf8'));\n",
  // `exec` with a redirect of its own: status and stdin are the program's.
  'log.sh': '#!/bin/sh\nexec node three.cjs "$@" 2>&1\n',
  'three.cjs':
    "console.error(process.argv.slice(2), require('fs').readFileSync(0, 'utf8')); process.exit(3);\n",
  'stay.sh': '#!/bin/sh\nexec node stay.cjs 2>stay.log\n',
  'stay.cjs':
    "setInterval(() => {}, 1000); console.log('pids ' + process.pid + ' ' + process.ppid);\n",
  'end.sh': '#!/bin/sh\nkill -0 "$1" && kill "$1"; echo "end $?"\n',
  // The synchronous forms: the exit, the input, the error of a sh file.
  'sync.cjs': `const { execFileSync, spawnSync } = require('node:child_process');
const { status, signal, stdout } = spawnSync('./log.sh', ['a b'], { input: 'in', encoding: 'utf8' });
console.log(status, signal, stdout);
try {
  execFileSync('sh', ['./option.sh']);
} catch (error) {
  console.log(error.status, String(error.stdout));
}
`,
  'programs.sh': `#!/bin/sh
set -e
out=$(node -e 'console.log(process.argv.slice(1))' a "b c")
echo "$out" "$#" "$2"
export V=1
node -e 'console.log(process.env.V)' || echo no
./node_modules/.bin/a from script
tool2 2>/dev/null || echo "missing $?"
node -e 'process.exit(5)' && echo no || echo "status $?"
(cd real && node -e 'console.log(process.cwd().split("/").pop())')
node -e 'console.error("to file")' 2>log; cat log
echo piped | node -e 'process.stdin.on("data", (b) => console.log("got " + b))'
sh -c 'echo "$0 $1"' zero one
. ./part.sh
node -e 'process.exit(6)'
echo never
`,
  'part.sh': 'echo "part $V"\n',
  // husky 9.1.7, unchanged.
  '.husky/_/h': `#!/usr/bin/env sh
[ "$HUSKY" = "2" ] && set -x
n=$(basename "$0")
s=$(dirname "$(dirname "$0")")/$n

[ ! -f "$s" ] && exit 0

if [ -f "$HOME/.huskyrc" ]; then
\techo "husky - '~/.huskyrc' is DEPRECATED, please move your code to ~/.config/husky/init.sh"
fi
i="\${XDG_CONFIG_HOME:-$HOME/.config}/husky/init.sh"
[ -f "$i" ] && . "$i"

[ "\${HUSKY-}" = "0" ] && exit 0

export PATH="node_modules/.bin:$PATH"
sh -e "$s" "$@"
c=$?

[ $c != 0 ] && echo "husky - $n script failed (code $c)"
[ $c = 127 ] && echo "husky - command not found in PATH=$PATH"
exit $c
`,
  '.husky/_/pre-commit': '#!/usr/bin/env sh\n. "$(dirname "$0")/h"',
  '.husky/pre-commit': 'a staged\nnode -e "process.exit(process.env.FAIL ? 4 : 0)"\necho checked\n',
  // An exec target judged by its resolved path: `/bin//sh -c` is `sh -c`.
  'canonical.sh': '#!/bin/sh\necho early\ns=/bin//sh\nexec "$s" -c "echo line"\n',
  'refused.cjs': REFUSED,
  'spawn-path.cjs': SPAWN_PATH,
  [`${STORE}/st/a`]: '#!/bin/sh\necho "st-a:$0:" "$@"\n',
  [`${STORE}/st/d`]: 'echo "st-d:$0:" "$@"\n',
  [`${APP}/node_modules/.bin/sa`]: launcher(root, 'a', 'a', TO_STORE),
  [`${APP}/node_modules/.bin/sd`]: launcher(root, 'd', 'd', TO_STORE),
  // From a cwd reached through a link, `..` is the physical parent's (node's cwd is getcwd's).
  'real/dir/x.sh': '#!/bin/sh\nexec node ../up.cjs\n',
  'real/up.cjs': "console.log('real-up');\n",
  'up.cjs': "console.log('root-up');\n",
  // A parent passing PWD = the link's path (as a shell after `cd lnk` does).
  'pwd.cjs': `const { join } = require('node:path');
const c = require('node:child_process').spawn('./x.sh', [], {
  cwd: 'lnk',
  env: { ...process.env, PWD: join(process.cwd(), 'lnk') },
  stdio: 'inherit',
});
c.on('close', (code) => console.log(code));
`,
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
  './node_modules/.bin/w x',
  './exec-direct.sh',
  'd x "y z"',
  './node_modules/.bin/gone x',
  // Launchers reached through the links (contract (1)): path, `sh file`, spawn, `PATH` lookup.
  './node_modules/app/node_modules/.bin/sa x "y z"',
  './node_modules/app/node_modules/.bin/sd x',
  'sh ./node_modules/app/node_modules/.bin/sa x',
  'node spawn-path.cjs - ./node_modules/app/node_modules/.bin/sd x',
  'node spawn-path.cjs node_modules/app/node_modules/.bin sa x',
  `node spawn-path.cjs ${APP}/node_modules/.bin sd x`,
  './bin/a x "y z"',
  './bin/d x',
  'node spawn-path.cjs - ./bin/a x',
  'node spawn-path.cjs bin a x',
  'node spawn-path.cjs ./bin/ d x',
  'cd lnk && ./x.sh',
  'node pwd.cjs',
  'printf "1234first\\nsecond\\nthird\\n" | ./left.sh x',
  './left.sh x <package.json',
  './programs.sh p "q r"',
  'sh -e ./programs.sh',
  'node spawn-path.cjs - ./programs.sh p',
  '.husky/_/pre-commit',
  'FAIL=1 .husky/_/pre-commit; echo $?',
  'HUSKY=0 .husky/_/pre-commit; echo $?',
  // Each program takes what it reads, the next goes on from there.
  'printf abcd | ./short.sh',
  './short.sh <digits',
  'printf "abc\\n" | ./poll.sh',
  // `exec` of node alone (its program on stdin), of a sh line; a `#!` line's option.
  './exec-bare.sh <script',
  'printf piped | ./log.sh x "y z"; echo $?',
  'node sync.cjs',
  // A sh file as a job (dash's `wait` tells of its end when it sees it, the terminal's bash does not), and one that signals a job.
  './stay.sh >/dev/null & kill $!; wait $! 2>/dev/null; echo $?',
  'sleep 60 & ./end.sh $!; wait $! 2>/dev/null; echo $?',
  './canonical.sh',
  './reach.sh',
  './option.sh',
  'node spawn-path.cjs - ./option.sh',
  'node_modules/npm/bin/node-gyp-bin/node-gyp rebuild "a b"',
  'npm_config_node_gyp=./node_modules/.bin/a node_modules/npm/bin/node-gyp-bin/node-gyp x',
];

// npm 11.21.3's progress spinner (`lib/utils/display.js` Progress.dots, after 200 ms): each frame
// written, then erased by `cursorTo(0)` + `clearLine(1)`.
const dropSpinner = (stderr: string): string =>
  [...'⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'].reduce((s, frame) => s.replaceAll(`${frame}\x1b[1G\x1b[0K`, ''), stderr);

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
    for (const [link, target] of Object.entries(LINKS)) symlinkSync(target, join(root, link));
    const nodeDir = dirname(process.execPath);
    // Bare env: no lane npm guard (tools/registry/src/lane-env.ts), no `CI`. npm's update
    // notice, a registry answer racing the script's end, is switched off here (#957).
    const env = {
      PATH: `${nodeDir}:${root}/node_modules/.bin:/usr/bin:/bin`,
      npm_config_update_notifier: 'false',
    };
    // As the Workbench runs each: a terminal line (`input` typed on its terminal).
    const oracle = (line: string, input?: string) =>
      observed(line, terminalLineSync(line, { cwd: root, env, input }), root);
    for (const line of LINES) {
      const row = oracle(line);
      if (line === 'npm run probe') {
        // On a terminal npm also draws its progress spinner on stderr, each frame erased
        // (`\x1b[1G\x1b[0K`); rifty's draws none (backlog/npm-client/npm-progress-spinner). Its
        // frames excluded, nothing else.
        row.stderr = dropSpinner(row.stderr);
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
    const links = await execLine(
      page,
      `node -e "for (const [l, t] of ${JSON.stringify(Object.entries(LINKS)).replaceAll('"', "'")}) require('fs').symlinkSync(t, l)"`,
    );
    expect(links.exit, links.out).toBe(0);
    for (const [index, line] of LINES.entries()) {
      const run = await terminalRun(page, line);
      expect
        .soft(observed(line, run, '/home/project'), `${line}\n${JSON.stringify(run)}`)
        .toEqual(expected[index]);
    }
    // The terminal's input after the exec: the script never read it, node does.
    const run = await terminalRun(page, 'tool i', 'typed\n');
    expect.soft(observed('tool i', run, '/home/project'), JSON.stringify(run)).toEqual(typed!);
    // Stop ends the sh and the program its redirected `exec` runs.
    const stopped = await page.evaluate(async (url) => {
      const fixture = await import(/* @vite-ignore */ url);
      const terminal = fixture.currentProject().terminals.open();
      let out = '';
      let up!: () => void;
      const ready = new Promise<void>((resolve) => {
        up = resolve;
      });
      const detach = terminal.attach((chunk: string) => {
        out += chunk;
        if (/pids \d+ \d+/u.test(out)) up();
      });
      try {
        const run = terminal.run('./stay.sh');
        await ready;
        const exit = await run.stop();
        return { out, exit };
      } finally {
        detach();
        await terminal.close();
      }
    }, sealedWorkbenchFixtureUrl);
    expect.soft(stopped.exit, JSON.stringify(stopped)).toEqual({ code: null, signal: 'SIGTERM' });
    const [, pid, ppid] = /pids (\d+) (\d+)/u.exec(stopped.out)!;
    const left = await terminalRun(
      page,
      `node -e "for (const p of [${pid}, ${ppid}]) try { process.kill(p, 0); console.log('alive', p) } catch (e) { console.log(e.code) }"`,
    );
    expect.soft(left.stdout.replaceAll('\r\n', '\n'), JSON.stringify(left)).toBe('ESRCH\nESRCH\n');
    // No TypeError in place of the name, nothing of the file run (no `early`).
    const spawned = await terminalRun(page, 'node refused.cjs');
    const seen = JSON.parse(spawned.stdout) as Record<string, unknown>;
    const name = expect.stringContaining('shell.builtin');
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
