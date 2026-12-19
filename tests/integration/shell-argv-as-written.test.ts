import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { NotImplementedError } from '../../packages/io/src/index.ts';
import { NODE_PROCESS_IDENTITY } from '../../packages/runtime-js/src/builtins/process-identity.ts';
import { buildChildExecutionPlan } from '../../packages/runtime-js/src/internal/node-entry-path.ts';
import { classifyNodeInvocation } from '../../packages/runtime-js/src/node-cli-invocation.ts';
import { createShellChildCommands } from '../../packages/shell/src/child-commands.ts';
import { Shell } from '../../packages/shell/src/index.ts';
import { handedOff } from '../../packages/shell/tests/_sh-handoff.ts';

/**
 * What a started program sees as its name and arguments (`$0`, `$1…`, node's `argv[1]`, `argv[2]`)
 * on three routes — a script's `exec`, a spawn, a typed line — against live dash and Node
 * (ADR-0618, Decision 167: the argv built once, as the kernel builds it for a `#!` file, the
 * pathname as written). A cell: status + stdout (`B…`: + stderr's first line).
 */

const NODE_DIR = dirname(process.execPath);
const P = `${NODE_DIR}:/usr/bin:/bin`;
const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-argv-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const fs = new MemoryFsSync();
const view = linkView(fs);
const mk = (x: string) => {
  mkdirSync(dirname(join(root, x)), { recursive: true });
  fs.mkdirSync(dirname(join(root, x)), { recursive: true });
};
const file = (x: string, s: string) => {
  mk(x);
  writeFileSync(join(root, x), s, { mode: 0o755 });
  fs.writeFileSync(join(root, x), new TextEncoder().encode(s), 0o755);
};
const link = (x: string, t: string) => {
  mk(x);
  symlinkSync(t, join(root, x));
  view.symlinkSync(t, join(root, x));
};
const SH = '#!/bin/sh\necho "0=$0 1=$1 2=$2"\n';
const NODE = '#!/usr/bin/env node\nconsole.log("argv " + JSON.stringify(process.argv.slice(1)))\n';
file('tool', SH);
file('node_modules/.bin/a', SH);
link('lbin', 'node_modules/.bin');
link('shlink', '/bin/sh');
link('bin2/runsh', '/bin/sh');
link('bin2/chainsh', 'runsh');
file('interp', SH);
file('script', `#!/usr/bin/env ${root}/interp\n`);
link('linked', 'script');
file('runner.cjs', 'console.log("argv " + JSON.stringify(process.argv.slice(1)))\n');
file('main', '#!/usr/bin/env -S node runner.cjs\n');
file('node_modules/pkg/bin.cjs', NODE);
link('node_modules/.bin/pkg', '../pkg/bin.cjs');
file('real/dir/pkg.cjs', NODE);
file('real/up.cjs', NODE);
file('up.cjs', 'console.log("ROOT up.cjs")\n');
file('real/node_modules/.bin/pk', NODE);
link('lnk', 'real/dir');
file('-v', `#!${process.execPath}\nconsole.log("FILE -v")\n`);
file('envdeep', '#!/usr/bin/env ./deep/../t2\n');
file('sub/t2', '#!/bin/sh\necho "sub/t2 0=$0"\n');
file('sub/inner/.keep', '');
link('deep', 'sub/inner');
file(
  'nw',
  '#!/usr/bin/env -S node --no-warnings\nconsole.log("argv " + JSON.stringify(process.argv.slice(1)))\n',
);
file(
  'real/app.cjs',
  '#!/usr/bin/env -S node -C prod\nconsole.log("argv " + JSON.stringify(process.argv.slice(1)))\n',
);
file('app.cjs', 'console.log("ROOT app.cjs")\n');

type Route = 'exec' | 'spawn' | 'typed';
interface Probe {
  readonly id: string;
  readonly routes: readonly Route[];
  /** cwd below the root, spelled through a link. */
  readonly dir?: string;
  /** `PATH` (exec: set in the script, not exported). */
  readonly path?: string;
  /** exec: the script starts from env {}. */
  readonly envEmpty?: boolean;
  /** A file at /bin/sh in rifty's file system. */
  readonly shadow?: boolean;
  readonly file: string;
  readonly args: readonly string[];
}
const ALL: readonly Route[] = ['exec', 'spawn', 'typed'];
/**
 * A node file without `-S` words, typed: the Workbench's execBin answers, which this test does not
 * run (no emulated host) — the real-host table measures it (PR #938), K1 pinned on the real PTY
 * host (workbench-project-runtime.test.ts «typed node file named -v»).
 */
const NO_EXEC_BIN: readonly Route[] = ['exec', 'spawn'];
const PROBES: readonly Probe[] = [
  { id: 'A1', routes: ALL, file: '/bin/sh', args: ['./tool', '/bin/sh'] },
  { id: 'A2', routes: ALL, file: './shlink', args: ['./tool', '/bin/sh'] },
  { id: 'A3', routes: ALL, file: './tool', args: ['./tool'] },
  { id: 'B1', routes: ALL, path: '/usr/bin:/bin', file: 'sh', args: ['absent'] },
  { id: 'B2', routes: ALL, file: './shlink', args: ['absent'] },
  { id: 'B3', routes: ['exec'], envEmpty: true, path: 'bin2', file: 'runsh', args: ['absent'] },
  { id: 'C1', routes: ALL, path: `lbin:${P}`, file: 'a', args: ['x'] },
  { id: 'C2', routes: ALL, path: `lbin/../.bin:${P}`, file: 'a', args: ['x'] },
  { id: 'C3', routes: ALL, file: './node_modules/.bin/a/', args: ['x'] },
  { id: 'D1', routes: NO_EXEC_BIN, path: `node_modules/.bin:${P}`, file: 'pkg', args: ['x'] },
  { id: 'D2', routes: NO_EXEC_BIN, file: './node_modules/.bin/pkg', args: ['x'] },
  { id: 'E1', routes: NO_EXEC_BIN, dir: 'lnk', file: '../up.cjs', args: [] },
  { id: 'E2', routes: NO_EXEC_BIN, dir: 'lnk', file: './pkg.cjs', args: [] },
  {
    id: 'E3',
    routes: NO_EXEC_BIN,
    dir: 'lnk',
    path: `../node_modules/.bin:${P}`,
    file: 'pk',
    args: [],
  },
  { id: 'E4', routes: ['exec'], dir: 'lnk', path: P, file: 'node', args: ['../up.cjs'] },
  {
    id: 'F1',
    routes: ['exec'],
    envEmpty: true,
    path: 'bin2',
    file: 'runsh',
    args: ['./tool', 'x'],
  },
  {
    id: 'F2',
    routes: ['exec'],
    envEmpty: true,
    path: '/usr/bin',
    file: 'sh',
    args: ['./tool', 'x'],
  },
  {
    id: 'F3',
    routes: ['exec'],
    envEmpty: true,
    shadow: true,
    path: '/usr/bin',
    file: 'sh',
    args: ['./tool', 'x'],
  },
  { id: 'G1', routes: ALL, file: './script', args: ['arg'] },
  { id: 'G2', routes: ALL, path: `.:${P}`, file: 'script', args: ['arg'] },
  { id: 'G3', routes: ALL, file: './linked', args: ['arg'] },
  { id: 'H1', routes: ALL, path: P, file: './main', args: ['arg'] },
  { id: 'K1', routes: ['spawn'], path: `:${P}`, file: '-v', args: [] },
  { id: 'M1', routes: NO_EXEC_BIN, file: './lnk/../up.cjs', args: [] },
  { id: 'M2', routes: NO_EXEC_BIN, file: `${root}/real//dir///pkg.cjs`, args: [] },
  { id: 'M3', routes: NO_EXEC_BIN, dir: 'lnk', path: `:${P}`, file: 'pkg.cjs', args: [] },
  {
    id: 'M4',
    routes: ['exec'],
    envEmpty: true,
    path: 'bin2',
    file: 'chainsh',
    args: ['./tool', 'x'],
  },
  { id: 'M5', routes: ['spawn', 'typed'], path: P, file: './nw', args: ['x'] },
  { id: 'L1', routes: ALL, file: './envdeep', args: [] },
  // An `-S` option's operand is not node's script (R1, #938 review): node's own parse finds it.
  { id: 'N1', routes: ['spawn', 'typed'], dir: 'lnk', file: '../app.cjs', args: [] },
];

/**
 * Declared, rifty's reading pinned next to the live one (compat shell.md ⚠️, backlog
 * shell/sh-executor-dash-differences): spawn's errors are ENOENT/EACCES only (Node ENOTDIR); the
 * terminal reports a file as a directory as bash does (dash 127 `not found`); rifty's node is
 * v24.0.0 (`process-identity.ts`); node options other than `-r`/`-C` are refused by name
 * (`child_process.spawn.node-option`, compat process.md); the terminal host's node keeps its named
 * gaps for any node option (`workbench.node.preload-context`, `bad option`; M5/N1 typed). Not here: E4 spawn and typed (`node ../up.cjs` from a linked cwd: runtime-js joins it with the
 * logical cwd, same backlog, pinned runtime-js/src/internal/node-entry-path.test.ts); E3 typed (the
 * Workbench hands a regular file in `.bin` to its launcher, `runtime-js.bin-launcher`, pinned
 * runtime-js/src/builtins/node-entry.test.ts); M5 exec (`exec node <option>`, refused by name).
 */
const DECLARED: Readonly<Record<string, Cell>> = {
  'C3/spawn': { status: 'ENOENT', out: '', err: '' },
  'C3/typed': { status: 126, out: '', err: './node_modules/.bin/a/: Not a directory' },
  'K1/spawn': { status: 0, out: 'v24.0.0\n', err: '' },
  'M5/spawn': { status: 'refused: badOption', out: '', err: '' },
  'M5/typed': { status: 9, out: '', err: 'node: bad option: --no-warnings' },
  'N1/typed': {
    status: 1,
    out: '',
    err: '../app.cjs: Not implemented: workbench.node.preload-context',
  },
};

type Cell = { readonly status: number | string | null; readonly out: string; readonly err: string };
const clean = (s: string) => s.replaceAll(root, '<root>');
const cell = (status: number | string | null, out: string, err: string): Cell => ({
  status,
  out: clean(out),
  err: clean(err.split('\n')[0] ?? ''),
});
const q = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
const line = (p: Probe) => [p.file, ...p.args].map(q).join(' ');
const at = (p: Probe) => join(root, p.dir ?? '');
const pwd = (p: Probe): Record<string, string> => (p.dir ? { PWD: at(p) } : {});
const scriptEnv = (p: Probe): Record<string, string> =>
  p.envEmpty ? {} : { PATH: P, HOME: root, ...pwd(p) };
const spawnEnv = (p: Probe) => ({ PATH: p.path ?? P, HOME: root, ...pwd(p) });
const live = (cmd: string, args: readonly string[], cwd: string, env: Record<string, string>) => {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
  return cell(code ?? r.status, r.stdout ?? '', r.stderr ?? '');
};
const capture = () => {
  const chunks: Buffer[] = [];
  return {
    write: (x: string | Uint8Array) => void chunks.push(Buffer.from(x)),
    text: () => Buffer.concat(chunks).toString(),
  };
};
const commands = createShellChildCommands({ fileSystem: () => view });

/**
 * Node as runtime-js starts it in `cwd`: runtime-js's own parse of node's argv and its plan of the
 * entry (both real), the planned file then run by Node, as the Worker route runs it.
 */
function runNode(argv: readonly string[], cwd: string): [number | null, string, string] {
  const invocation = classifyNodeInvocation(argv);
  if (invocation.kind === 'version') return [0, `${NODE_PROCESS_IDENTITY.version}\n`, ''];
  if (invocation.kind !== 'entry') throw new Refused(invocation.kind);
  const plan = buildChildExecutionPlan(cwd, undefined, invocation.arg);
  const args = [...(invocation.execArgv ?? []), plan.entryPath!, ...invocation.scriptArgs];
  const r = spawnSync(process.execPath, args, {
    cwd: plan.cwd,
    env: { PATH: P },
    encoding: 'utf8',
  });
  return [r.status, r.stdout, r.stderr];
}
/** A node argv runtime-js's launcher refuses by name (`child_process.spawn.node-option` …). */
class Refused extends Error {}
const node = (argv: readonly string[], cwd: string): Cell => cell(...runNode(argv, cwd));
/**
 * The terminal host's node (the Workbench's `node` command): runtime-js's parse, node options its
 * named gaps — pinned on the real host, workbench-project-runtime.test.ts «typed node file with
 * node options in its #! line».
 */
function hosted(argv: readonly string[], cwd: string): Cell {
  const invocation = classifyNodeInvocation(argv);
  if (invocation.kind === 'badOption') return cell(9, '', `node: bad option: ${invocation.flag}`);
  if (invocation.kind === 'entry' && invocation.execArgv !== undefined)
    throw new NotImplementedError('workbench.node.preload-context');
  return node(argv, cwd);
}

/** A sh process from `zero`, each `exec` taken as the Worker takes it (node: its physical cwd). */
async function shProcess(
  zero: string,
  args: readonly string[],
  cwd: string,
  env: Record<string, string>,
): Promise<Cell> {
  const [status, out, err] = await handedOff(
    fs,
    { file: zero, args, cwd, env, stdout: capture(), stderr: capture() },
    // The Worker chdirs (getcwd: physical), then starts node there (node-entry-sh.ts).
    (argv, where) => runNode(argv, realpathSync(where.cwd)),
  );
  return cell(status, out, err);
}

const scriptText = (p: Probe) => `#!/bin/sh\n${p.path ? `PATH=${p.path}; ` : ''}exec ${line(p)}\n`;

async function rifty(p: Probe, route: Route): Promise<Cell> {
  if (route === 'exec') return shProcess('./test.sh', [], at(p), scriptEnv(p));
  if (route === 'spawn') {
    const found = commands.lookup(p.file, p.args, {
      cwd: at(p),
      env: spawnEnv(p),
      programs: ['node'],
    });
    switch (found.kind) {
      case 'refusal':
        throw found.error;
      case 'error':
        return cell(found.code, '', '');
      case 'sh':
        return shProcess(found.argv[0]!, found.argv.slice(1), at(p), spawnEnv(p));
      case 'node':
        return node(found.argv, found.cwd);
      case 'machine':
        return node(p.args, at(p));
      case 'program': {
        const [out, err] = [capture(), capture()];
        const exit = await found.run({
          cwd: at(p),
          env: spawnEnv(p),
          stdout: out,
          stderr: err,
          programs: [],
          spawn: () => Promise.reject(new Error('no child')),
        });
        return cell(exit.code, out.text(), err.text());
      }
    }
  }
  const [out, err] = [capture(), capture()];
  const shell = new Shell({
    cwd: at(p),
    env: spawnEnv(p),
    fileSystem: view,
    // The Workbench's execBin is not emulated (NO_EXEC_BIN): a cell reaching it fails here.
    execBin: async (path) => {
      throw new Error(`execBin ${path}: answered by the Workbench, not this test`);
    },
    execSh: async (zero, argv, ctx) => {
      const r = await shProcess(zero, argv, ctx.cwd, ctx.env);
      out.write(r.out);
      err.write(r.err);
      return r.status as number;
    },
  });
  shell.registerCommand('node', async (argv, ctx) => {
    const r = hosted(argv, ctx.cwd);
    out.write(r.out);
    err.write(r.err);
    return r.status as number;
  });
  try {
    const r = await shell.run(line(p), {
      onOutput: (b, s) => (s === 'stdout' ? out : err).write(b),
    });
    return cell(r.exit.code, out.text(), err.text());
  } finally {
    await shell.dispose();
  }
}

function reference(p: Probe, route: Route): Cell {
  if (route === 'exec') return live('/bin/sh', ['./test.sh'], at(p), scriptEnv(p));
  if (route === 'spawn') return live(p.file, p.args, at(p), spawnEnv(p));
  return live('/bin/sh', ['-c', line(p)], at(p), spawnEnv(p));
}

const CELLS = PROBES.flatMap((p) =>
  p.routes.map((route) => [`${p.id}/${route}`, p, route] as const),
);

describe.runIf(process.platform === 'linux')('what a started program sees, as dash/Node', () => {
  it.each(CELLS)('%s', async (key, p, route) => {
    if (route === 'exec') file(join(p.dir ? 'real/dir' : '', 'test.sh'), scriptText(p));
    if (p.shadow) {
      fs.mkdirSync('/bin', { recursive: true });
      fs.writeFileSync('/bin/sh', new TextEncoder().encode('echo vfs-sh\n'), 0o755);
    }
    try {
      const theirs = reference(p, route);
      const ours = await rifty(p, route).catch((error: unknown) => {
        if (error instanceof Refused) return cell(`refused: ${error.message}`, '', '');
        throw error;
      });
      const seen = (c: Cell) => (p.id.startsWith('B') ? c : { ...c, err: '' });
      const declared = DECLARED[key];
      if (declared) {
        expect(theirs).not.toEqual(declared);
        expect(ours).toEqual(declared);
      } else expect(seen(ours)).toEqual(seen(theirs));
    } finally {
      if (p.shadow) fs.rmSync('/bin/sh', {});
    }
  });
});
