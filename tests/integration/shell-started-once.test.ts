import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NODE_PROCESS_IDENTITY } from '../../packages/runtime-js/src/builtins/process-identity.ts';
import { installChildCommandExecutor } from '../../packages/runtime-js/src/internal/index.ts';
import { createShellChildCommands } from '../../packages/shell/src/child-commands.ts';
import { Shell } from '../../packages/shell/src/shell.ts';
import { MemoryFsSync, linkView, setSyncMirror } from '../../packages/vfs/src/internal/index.ts';

/**
 * Decision 167/172 invariant: each started program's name or spelling is searched once, where its
 * target is admitted — `reach` (`program-dirs.ts`, the one resolver) of the spelling, of each
 * `PATH` candidate, of a `/bin/<name>` derived from a name. What runs then travels as found: no
 * search again downstream. Exempt: an open of the admitted physical path (the script `exec`
 * route's Worker re-walks it; not drawn here). Counted through the real runtime-js `spawn` and
 * the shell's real lookups; the recorder only reads (`reach` runs as shipped).
 */
const searched = vi.hoisted(() => [] as string[]);
vi.mock('../../packages/shell/src/program-dirs.ts', async (original) => {
  const real = await original<typeof import('../../packages/shell/src/program-dirs.ts')>();
  return {
    ...real,
    reach: (...args: Parameters<typeof real.reach>) => {
      searched.push(args[2]);
      return real.reach(...args);
    },
  };
});

const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-once-')));
const fs = new MemoryFsSync();
const view = linkView(fs);
const mk = (x: string) => {
  mkdirSync(join(root, x, '..'), { recursive: true });
  fs.mkdirSync(join(root, x, '..'), { recursive: true });
};
const file = (x: string, s: string) => {
  mk(x);
  writeFileSync(join(root, x), s, { mode: 0o755 });
  fs.writeFileSync(join(root, x), new TextEncoder().encode(s), 0o755);
};
const link = (x: string, target: string) => {
  mk(x);
  symlinkSync(target, join(root, x));
  view.symlinkSync(target, join(root, x));
};
// Node files hand node a runner (a same-realm child runs no `#!` file itself).
const RUNNER = '#!/usr/bin/env -S node runner.cjs\n';
file('runner.cjs', 'console.log("ran " + JSON.stringify(process.argv.slice(2)))\n');
file('tool.cjs', RUNNER);
file('interp.cjs', RUNNER);
file('chain', '#!/usr/bin/env ./interp.cjs\n');
link('shlink', '/bin/sh');
link('bin/runsh', '/bin/sh');
file('real/dir/cwd.cjs', '#!/usr/bin/env -S node cwd-runner.cjs\n');
file('real/dir/cwd-runner.cjs', 'console.log(process.cwd())\n');
file('real/dir/plain.cjs', '#!/usr/bin/env node\n');
file('real/dir/show.cjs', '#!/usr/bin/env node\nconsole.log(process.cwd())\n');
link('lnk', 'real/dir');
const NODE_DIR = join(process.execPath, '..');
const ENV = { PATH: '/usr/bin:/bin', HOME: root };

let spawn: typeof import('../../packages/runtime-js/src/builtins/child_process.ts').spawn;
beforeAll(async () => {
  await import('../../packages/runtime-js/src/builtins/index.ts');
  await import('../../packages/runtime-js/src/module-loader/loader.ts');
  ({ spawn } = await import('../../packages/runtime-js/src/builtins/child_process.ts'));
  setSyncMirror(view);
  installChildCommandExecutor(createShellChildCommands({ fileSystem: () => view }));
});
afterAll(() => {
  installChildCommandExecutor(null);
  rmSync(root, { recursive: true, force: true });
});

type Reading = readonly [code: number | null | string, out: string, err: string];
const clean = (s: string) => s.replaceAll(root, '<root>');
async function spawned(
  name: string,
  args: readonly string[],
  cwd = root,
  env: Record<string, string> = ENV,
): Promise<Reading> {
  try {
    const child = spawn(name, [...args], { cwd, env });
    let [out, err] = ['', ''];
    child.stdout?.on('data', (d: Uint8Array) => {
      out += String(d);
    });
    child.stderr?.on('data', (d: Uint8Array) => {
      err += String(d);
    });
    child.stdin?.end();
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (c: number | null) => resolve(c));
    });
    return [code, clean(out), clean(err)];
  } catch (error) {
    return ['thrown', '', clean((error as Error).message)];
  }
}

/** A typed line; the terminal's node is runtime-js's (its own parse of node's argv, no lookup). */
async function typed(line: string, cwd = root, hostCwds: string[] = []): Promise<Reading> {
  const out: string[] = [];
  const node = async (argv: readonly string[], at: string) => {
    hostCwds.push(clean(at));
    const [code, text] = await spawned(NODE_PROCESS_IDENTITY.execPath, argv, at);
    out.push(text);
    return typeof code === 'number' ? code : 1;
  };
  const shell = new Shell({
    cwd,
    env: { ...ENV, PWD: cwd },
    fileSystem: view,
    execBin: (path, argv, ctx) => node([path, ...argv], ctx.cwd),
  });
  shell.registerCommand('node', (argv, ctx) => node(argv, ctx.cwd));
  try {
    const r = await shell.run(line);
    return [r.exit.code, out.join('') + clean(r.stdout), clean(r.stderr)];
  } finally {
    await shell.dispose();
  }
}

interface Row {
  readonly route: string;
  readonly run: () => Promise<Reading>;
  /** Every spelling `reach` walked, in order: one search per started program. */
  readonly searched: readonly string[];
  readonly reading: Reading;
}
const ran = (args: string) => `ran ${args}\n`;
// `/usr/bin/node`: env's search for node (`#!/usr/bin/env -S node …`), the interpreter's own start.
const ROWS: readonly Row[] = [
  {
    route: 'spawn node file',
    run: () => spawned('./tool.cjs', ['x']),
    searched: ['./tool.cjs', '/usr/bin/node'],
    reading: [0, ran('["./tool.cjs","x"]'), ''],
  },
  {
    route: 'spawn env chain',
    run: () => spawned('./chain', ['x']),
    searched: ['./chain', './interp.cjs', '/usr/bin/node'],
    reading: [0, ran('["./interp.cjs","./chain","x"]'), ''],
  },
  {
    route: 'spawn sh on PATH',
    run: () => spawned('sh', ['absent']),
    searched: ['/usr/bin/sh', 'absent'],
    reading: [2, '', 'sh: 0: cannot open absent: No such file\n'],
  },
  {
    route: 'typed node file',
    run: () => typed('./tool.cjs x'),
    searched: ['./tool.cjs', '/usr/bin/node'],
    reading: [0, ran('["./tool.cjs","x"]'), ''],
  },
  {
    route: 'typed env',
    run: () => typed('env ./tool.cjs x'),
    searched: ['./tool.cjs', '/usr/bin/node'],
    reading: [0, ran('["./tool.cjs","x"]'), ''],
  },
  {
    route: 'sh -c line: node file',
    run: () => spawned('/bin/sh', ['-c', './tool.cjs x']),
    searched: ['/bin/sh', './tool.cjs', '/usr/bin/node'],
    reading: [0, ran('["./tool.cjs","x"]'), ''],
  },
  {
    route: 'sh -c line: sh through a link',
    run: () => spawned('/bin/sh', ['-c', './shlink absent']),
    searched: ['/bin/sh', './shlink', 'absent'],
    reading: [2, '', './shlink: 0: cannot open absent: No such file\n'],
  },
  {
    route: 'sh -c line: sh through a link on PATH',
    run: () => spawned('/bin/sh', ['-c', 'PATH=bin runsh absent']),
    searched: ['/bin/sh', 'bin/runsh', 'absent'],
    reading: [2, '', 'runsh: 0: cannot open absent: No such file\n'],
  },
  {
    route: 'sh -c line: env chain',
    run: () => spawned('/bin/sh', ['-c', './chain x']),
    searched: ['/bin/sh', './chain', './interp.cjs', '/usr/bin/node'],
    reading: [0, ran('["./interp.cjs","./chain","x"]'), ''],
  },
];

describe('a started program is searched once (Decision 167/172)', () => {
  it.each(ROWS.map((r) => [r.route, r] as const))('%s', async (_route, row) => {
    searched.length = 0;
    const reading = await row.run();
    expect({ searched: [...searched], reading }).toEqual({
      searched: row.searched,
      reading: row.reading,
    });
  });
});

// A node file's process.cwd() is getcwd, the physical dir, as Node (live). The typed line hands a
// node file without `-S` words to the host's node in the logical cwd (declared: compat shell.md
// ⚠️, backlog shell/cwd-through-link-physical-dotdot).
describe.runIf(process.platform === 'linux')('a node file started from a linked cwd', () => {
  const here = join(root, 'lnk');
  const live = () => {
    const r = spawnSync('./cwd.cjs', [], {
      cwd: here,
      env: { PATH: `${NODE_DIR}:/usr/bin:/bin`, PWD: here },
      encoding: 'utf8',
    });
    return [r.status, clean(r.stdout), clean(r.stderr)] as const;
  };
  it('spawn: process.cwd() as Node', async () => {
    expect(await spawned('./cwd.cjs', [], here)).toEqual(live());
  });
  it('typed with `-S` words: process.cwd() as Node', async () => {
    expect(await typed('./cwd.cjs', here)).toEqual(live());
  });
  // A same-realm child runs no `#!` file: read the cwd the line hands runtime-js's node (its cwd).
  it('sh -c line, no `-S` words: node handed the cwd process.cwd() reads in Node', async () => {
    const lookup = createShellChildCommands({ fileSystem: () => view }).lookup(
      'sh',
      ['-c', './show.cjs'],
      { cwd: here, env: ENV, programs: ['node'] },
    );
    if (lookup.kind !== 'program') throw new Error(lookup.kind);
    const handed: string[] = [];
    await lookup.run({
      cwd: here,
      env: ENV,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
      programs: ['node'],
      spawn: async (name, _argv, _found, stdio) => {
        handed.push(`${name} ${clean(stdio.cwd)}\n`);
        return { code: 0, signal: null };
      },
    });
    const live = spawnSync('/bin/sh', ['-c', './show.cjs'], {
      cwd: here,
      env: { PATH: `${NODE_DIR}:/usr/bin:/bin`, PWD: here },
      encoding: 'utf8',
    });
    expect(handed).toEqual([`node ${clean(live.stdout)}`]);
  });
  it('typed without `-S` words: declared, the host gets the logical cwd', async () => {
    const hostCwds: string[] = [];
    await typed('./plain.cjs', here, hostCwds);
    expect(live()[1]).toBe('<root>/real/dir\n');
    expect(hostCwds).toEqual(['<root>/lnk']);
  });
});

// The lookup a host program hands its child is out of a caller's reach: spawn's options are Node's.
describe('spawn options cannot carry a lookup', () => {
  const options = [{ __found: { kind: 'machine', name: 'node' } }, { __found: false }];
  it.each(options.map((o) => [JSON.stringify(o), o] as const))('%s: as Node', async (_, extra) => {
    const node = (name: string, args: string[]) => {
      const r = spawnSync(name, args, { cwd: root, env: ENV, encoding: 'utf8', ...extra });
      return [(r.error as NodeJS.ErrnoException | undefined)?.code ?? r.status, r.stdout ?? ''];
    };
    const rifty = async (name: string, args: string[]) => {
      const child = spawn(name, args, { cwd: root, env: ENV, ...extra });
      let out = '';
      child.stdout?.on('data', (d: Uint8Array) => {
        out += String(d);
      });
      return [
        await new Promise((resolve) => {
          child.once('error', (e: NodeJS.ErrnoException) => resolve(e.code));
          child.once('close', resolve);
        }),
        out,
      ];
    };
    for (const [name, args] of [
      ['absent-938', ['--version']],
      ['/bin/sh', ['-c', 'echo ok']],
    ] as const)
      expect(await rifty(name, [...args])).toEqual(node(name, [...args]));
  });
});

// Node reads only its own option names; a getter that spells each key sees no internal one, on
// the options or on their prototype.
it.each(['proxy', 'prototype'] as const)(
  'spawn options behind a %s getter: as Node',
  async (at) => {
    const options = () => {
      const trap = new Proxy(
        { cwd: root, env: ENV },
        {
          get: (target, key, receiver) =>
            Reflect.get(target, `options.${key as string}`.slice(8), receiver),
        },
      );
      return at === 'proxy' ? trap : Object.create(trap);
    };
    const node = spawnSync('/bin/sh', ['-c', 'echo ok'], { cwd: root, env: ENV, encoding: 'utf8' });
    const child = spawn('/bin/sh', ['-c', 'echo ok'], options());
    let out = '';
    child.stdout?.on('data', (d: Uint8Array) => {
      out += String(d);
    });
    const code = await new Promise((resolve) => child.once('close', resolve));
    expect([code, out]).toEqual([node.status, node.stdout]);
  },
);
