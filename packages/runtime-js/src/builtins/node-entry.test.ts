/**
 * Mechanism tests for `runNodeEntry` (ADR-0137 fix) — the shared "run a VFS
 * Node entry through the module loader" primitive that both the shell
 * `.bin` executor and `child_process` spawn route through.
 *
 * REAL Memory VFS + REAL `createModuleLoader` — no mock of the unit under test.
 * This pins the MECHANISM (shebang-stripped, relative-import-resolving entry
 * execution) without a Worker realm; the Worker transport is COI/e2e-only.
 */

import type { KernelProcessSpec } from '@riftydev/kernel';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { beginNodeEvalUnhandled, resetKeepalive } from '../internal/event-loop-keepalive.ts';
import { groupHooks } from '../internal/group-hooks.ts';
import { handleRealmUncaughtError } from '../internal/realm-error-traps.ts';
import { installNodeProcessShim } from '../ipc/install-process.ts';
import { installConsole } from '../repl/console.ts';
import { FATAL_TRAILER, formatFatalReport } from './fatal-report.ts';
import { createRequire } from './module.ts';
import { parseBinLauncherTarget, runNodeEntry } from './node-entry.ts';
import { setActiveNodeProcessBootstrap } from './process-bootstrap-identity.ts';
import { NodeProcess } from './process.ts';

const g = globalThis as Record<string, unknown>;
const originalProcessDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'process');

afterEach(() => {
  resetSyncMirror();
  resetKeepalive();
  setActiveNodeProcessBootstrap(null);
  if (originalProcessDescriptor === undefined) Reflect.deleteProperty(globalThis, 'process');
  else Object.defineProperty(globalThis, 'process', originalProcessDescriptor);
});

/** The realm's process is rifty's, started with `execArgv`. */
function startWith(execArgv: string[]): void {
  const owned = new NodeProcess();
  owned.execArgv = execArgv;
  Object.defineProperty(globalThis, 'process', { value: owned, configurable: true });
}

describe('parseBinLauncherTarget', () => {
  it('extracts the dynamic-import target from a linker launcher shim', () => {
    const shim = "#!/usr/bin/env node\nimport('../widget/cli.js');\n";
    expect(parseBinLauncherTarget(shim)).toBe('../widget/cli.js');
  });

  it('returns null when the source is not a recognizable launcher', () => {
    expect(parseBinLauncherTarget('console.log(1);\n')).toBeNull();
  });
});

describe('runNodeEntry', () => {
  it('runs a .bin launcher by importing its CJS target through the loader (shebang + relative)', async () => {
    const vfs = new MemoryFsSync();
    setSyncMirror(vfs);
    vfs.loadFixture({
      '/proj/node_modules/.bin/cli': "#!/usr/bin/env node\nimport('../widget/cli.js');\n",
      '/proj/node_modules/widget/package.json': JSON.stringify({ name: 'widget' }),
      '/proj/node_modules/widget/cli.js':
        'globalThis.__cli = (globalThis.__cli ?? 0) + 1; module.exports = {};\n',
    });
    g.__cli = 0;

    await runNodeEntry({ vfs, entryPath: '/proj/node_modules/.bin/cli', cwd: '/proj', bin: true });
    await new Promise((r) => setTimeout(r, 0)); // settle the shim's dynamic import

    expect(g.__cli).toBe(1);
  });

  // Node 24, `.bin/x -> ../x/cli.js` run as `node_modules/.bin/x a b`:
  // {"file":"/node_modules/x/cli.js","lib":"lib","argv1":"/node_modules/.bin/x","args":["a","b"]}
  it('runs a .bin link as npm writes it: the bin, main through its real path (ADR-0596)', async () => {
    const vfs = new MemoryFsSync();
    setSyncMirror(vfs);
    vfs.loadFixture({
      '/proj/node_modules/x/cli.js':
        '#!/usr/bin/env node\nglobalThis.__linkBin = { file: __filename, lib: require("./lib/v.js") };\n',
      '/proj/node_modules/x/lib/v.js': 'module.exports = "lib";\n',
    });
    vfs.mkdirSync('/proj/node_modules/.bin', { recursive: true });
    vfs.symlinkSync('../x/cli.js', '/proj/node_modules/.bin/x');

    await runNodeEntry({ vfs, entryPath: '/proj/node_modules/.bin/x', cwd: '/proj', bin: true });

    expect(g.__linkBin).toEqual({ file: '/proj/node_modules/x/cli.js', lib: 'lib' });
  });

  it('reads a launcher shim through a linked directory (store answers ELINK)', async () => {
    const vfs = new MemoryFsSync();
    setSyncMirror(vfs);
    vfs.loadFixture({
      '/real/node_modules/.bin/cli': "#!/usr/bin/env node\nimport('../widget/cli.js');\n",
      '/real/node_modules/widget/cli.js': 'globalThis.__viaDirLink = 1;\n',
    });
    vfs.mkdirSync('/proj', { recursive: true });
    vfs.symlinkSync('../real/node_modules', '/proj/node_modules');
    g.__viaDirLink = 0;

    await runNodeEntry({ vfs, entryPath: '/proj/node_modules/.bin/cli', cwd: '/proj', bin: true });
    await new Promise((r) => setTimeout(r, 0));

    expect(g.__viaDirLink).toBe(1);
  });

  // The isolate guest's realm: no `child_process` group registers itself there.
  it('refuses --watch by name where no process can start, the program not run', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ '/proj/a.js': 'globalThis.__watched = true;' });
    g.__watched = false;
    const { childProcess } = groupHooks;
    onTestFinished(() => {
      groupHooks.childProcess = childProcess;
    });
    groupHooks.childProcess = undefined;
    startWith(['--watch', '--', '/proj/a.js']);
    await expect(runNodeEntry({ vfs, entryPath: '/proj/a.js', cwd: '/proj' })).rejects.toThrow(
      'Not implemented: node.option.--watch',
    );
    expect(g.__watched).toBe(false);
  });

  it('refuses by name a .bin link to a non-node program (Linux would exec /bin/sh)', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ '/proj/node_modules/x/s.sh': '#!/bin/sh\necho sh-ran\n' });
    vfs.mkdirSync('/proj/node_modules/.bin', { recursive: true });
    vfs.symlinkSync('../x/s.sh', '/proj/node_modules/.bin/s');

    await expect(
      runNodeEntry({ vfs, entryPath: '/proj/node_modules/.bin/s', cwd: '/proj', bin: true }),
    ).rejects.toThrow(/runtime-js\.bin-launcher.*non-node program.*#!\/bin\/sh/);
  });

  // Declared (compat shell.md ⚠️, backlog shell/sh-executor-dash-differences «a regular node file in
  // `.bin`»): Linux runs a regular `#!…node` file in `.bin` as node (live Node 24 below); the
  // Workbench hands it here as a launcher and it is refused by name.
  it('declared: refuses a regular node file in .bin that Node runs', async () => {
    const { spawnSync } = await import('node:child_process');
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const text = '#!/usr/bin/env node\nconsole.log("pk ran")\n';
    const dir = mkdtempSync(`${tmpdir()}/rifty-bin-`);
    try {
      mkdirSync(`${dir}/node_modules/.bin`, { recursive: true });
      writeFileSync(`${dir}/node_modules/.bin/pk`, text, { mode: 0o755 });
      const path = `${process.execPath.replace(/\/node$/, '')}:/usr/bin:/bin`;
      const live = spawnSync('pk', [], { cwd: dir, env: { PATH: `node_modules/.bin:${path}` } });
      expect(String(live.stdout)).toBe('pk ran\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ '/proj/node_modules/.bin/pk': text });
    await expect(
      runNodeEntry({ vfs, entryPath: '/proj/node_modules/.bin/pk', cwd: '/proj', bin: true }),
    ).rejects.toThrow(/runtime-js\.bin-launcher.*unrecognized node_modules\/\.bin launcher shim/);
  });

  it('runs a .bin launcher whose target is ESM', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/proj/node_modules/.bin/cli': "#!/usr/bin/env node\nimport('../widget/bin.mjs');\n",
      '/proj/node_modules/widget/package.json': JSON.stringify({ name: 'widget' }),
      '/proj/node_modules/widget/bin.mjs': 'globalThis.__cliEsm = 1;\nexport {};\n',
    });
    g.__cliEsm = 0;

    await runNodeEntry({ vfs, entryPath: '/proj/node_modules/.bin/cli', cwd: '/proj', bin: true });
    await new Promise((r) => setTimeout(r, 0));

    expect(g.__cliEsm).toBe(1);
  });

  // Node 24.16, `node -r ./pre.cjs node_modules/.bin/cli` over npm's links: the same.
  it.each([
    ['wrote Module.wrapper', "require('module').wrapper[0] += 'var marker = 1;';", 'number'],
    [
      'replaced Module._load',
      "const M = require('module'); const l = M._load; M._load = function () { return l.apply(this, arguments); };",
      'undefined',
    ],
    [
      'replaced Module.runMain',
      "const M = require('module'); const r = M.runMain; M.runMain = function () { return r.apply(this, arguments); };",
      'undefined',
    ],
  ])('runs a .bin launcher after a preload %s', async (_, preload, marker) => {
    for (const [target, text, printed] of [
      ['cli.js', 'globalThis.__launched = [__filename, typeof marker];', marker],
      ['bin.mjs', 'globalThis.__launched = [import.meta.filename, typeof marker];', 'undefined'],
    ] as const) {
      const vfs = new MemoryFsSync();
      setSyncMirror(vfs);
      vfs.loadFixture({
        '/proj/pre.cjs': preload,
        '/proj/node_modules/.bin/cli': `#!/usr/bin/env node\nimport('../widget/${target}');\n`,
        [`/proj/node_modules/widget/${target}`]: text,
      });
      startWith(['-r', '/proj/pre.cjs']);
      const entryPath = '/proj/node_modules/.bin/cli';
      await runNodeEntry({ vfs, entryPath, cwd: '/proj', bin: true });
      // A replaced `runMain` starts an ES module main; nothing waits for it here.
      await expect
        .poll(() => g.__launched)
        .toEqual([`/proj/node_modules/widget/${target}`, printed]);
      Reflect.deleteProperty(g, '__launched');
    }
  });

  // Node 24.16 over npm's links, the same preload: MODULE_NOT_FOUND, ERR_INVALID_PACKAGE_CONFIG; neither file runs.
  it.each([
    ['is gone', '../gone/cli.js', {}, 'ERR_MODULE_NOT_FOUND'],
    [
      'has a broken package.json',
      '../broken',
      { '/proj/node_modules/broken/package.json': '{' },
      'ERR_INVALID_PACKAGE_CONFIG',
    ],
  ])('a .bin launcher whose target %s runs no file of the cwd', async (_, target, files, code) => {
    const vfs = new MemoryFsSync();
    setSyncMirror(vfs);
    vfs.loadFixture({
      '/proj/pre.cjs': "require('module').wrapper[0] += 'var marker = 1;';",
      '/proj/node_modules/.bin/cli': `#!/usr/bin/env node\nimport('${target}');\n`,
      '/gone/cli.js': 'globalThis.__foreign = true;',
      '/broken/index.js': 'globalThis.__foreign = true;',
      ...files,
    });
    startWith(['-r', '/proj/pre.cjs']);
    onTestFinished(() => void Reflect.deleteProperty(g, '__foreign'));
    const entryPath = '/proj/node_modules/.bin/cli';
    await expect(runNodeEntry({ vfs, entryPath, cwd: '/proj', bin: true })).rejects.toMatchObject({
      code,
    });
    expect(g.__foreign).toBeUndefined();
  });

  it('runs a Prettier-style CJS bin that builds its ESM importer with Function', async () => {
    const vfs = new MemoryFsSync();
    setSyncMirror(vfs);
    vfs.loadFixture({
      '/proj/node_modules/.bin/prettier':
        "#!/usr/bin/env node\nimport('../prettier/bin/prettier.cjs');\n",
      '/proj/node_modules/prettier/package.json': JSON.stringify({ name: 'prettier' }),
      '/proj/node_modules/prettier/bin/prettier.cjs': `
        const importModule = new Function('specifier', 'return import(specifier)');
        module.exports.__promise = importModule('../internal/legacy-cli.mjs').then((m) => m.run());
      `,
      '/proj/node_modules/prettier/internal/legacy-cli.mjs': `
        import fs from 'node:fs';
        export function run() {
          fs.writeFileSync('/proj/out.txt', 'formatted');
        }
      `,
    });

    await runNodeEntry({
      vfs,
      entryPath: '/proj/node_modules/.bin/prettier',
      cwd: '/proj',
      bin: true,
    });
    await new Promise((r) => setTimeout(r, 0));

    expect(new TextDecoder().decode(vfs.readFileBytesSync('/proj/out.txt'))).toBe('formatted');
  });

  it('awaits a CJS bin exported __promise before the launcher run resolves', async () => {
    const vfs = new MemoryFsSync();
    setSyncMirror(vfs);
    vfs.loadFixture({
      '/proj/node_modules/.bin/prettier':
        "#!/usr/bin/env node\nimport('../prettier/bin/prettier.cjs');\n",
      '/proj/node_modules/prettier/package.json': JSON.stringify({ name: 'prettier' }),
      '/proj/node_modules/prettier/bin/prettier.cjs': `
        const fs = require('node:fs');
        module.exports.__promise = new Promise((resolve) => {
          setTimeout(() => {
            fs.writeFileSync('/proj/async-out.txt', 'settled');
            resolve();
          }, 0);
        });
      `,
    });

    await runNodeEntry({
      vfs,
      entryPath: '/proj/node_modules/.bin/prettier',
      cwd: '/proj',
      bin: true,
    });

    expect(new TextDecoder().decode(vfs.readFileBytesSync('/proj/async-out.txt'))).toBe('settled');
  });

  it('runs a plain Node script entry (child_process node <script>) including a shebang', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/script.js': '#!/usr/bin/env node\nglobalThis.__script = 1;\n',
    });
    g.__script = 0;

    await runNodeEntry({ vfs, entryPath: '/work/script.js', cwd: '/work' });

    expect(g.__script).toBe(1);
  });

  it('projects a hashbang eval syntax error onto its second source line', async () => {
    const vfs = new MemoryFsSync();
    const source = '#!/usr/bin/env node\nreturn 1';
    let thrown: unknown;

    try {
      await runNodeEntry({
        kind: 'eval',
        vfs,
        cwd: '/work',
        source,
        print: false,
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(SyntaxError);
    expect((thrown as Error).stack).toBe(
      '[eval]:2\nreturn 1\n^^^^^^\nReturn statement is not allowed here\n\nSyntaxError: Illegal return statement',
    );
  });

  // `explicitCommonJs`: an embedder's own (packed proof: `compiler-probe.ts`), no command line.
  it.each([
    ['--input-type=commonjs', {}],
    ['explicitCommonJs', { explicitCommonJs: true, esModule: true }],
  ] as const)('projects an explicit CommonJS TypeScript syntax error: %s', async (by, options) => {
    const vfs = new MemoryFsSync();
    const source = 'const n: number = 1';
    let thrown: unknown;

    if (by.startsWith('--')) startWith([by, '-e', source]);
    try {
      await runNodeEntry({
        kind: 'eval',
        vfs,
        cwd: '/work',
        source,
        print: false,
        ...options,
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(SyntaxError);
    expect((thrown as Error).stack).toBe(
      '[eval]:1\nconst n: number = 1\n      ^\n\nSyntaxError: Missing initializer in const declaration',
    );
  });

  it("takes no options from an embedder's own process", async () => {
    const { execArgv } = process;
    const { NODE_OPTIONS } = process.env;
    process.execArgv = ['--import', './host.mjs'];
    process.env.NODE_OPTIONS = '--not-an-option';
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ '/app/main.cjs': 'globalThis.__embedded = true;' });
    try {
      await runNodeEntry({ vfs, entryPath: '/app/main.cjs', cwd: '/app' });
      expect(g.__embedded).toBe(true);
    } finally {
      process.execArgv = execArgv;
      if (NODE_OPTIONS === undefined) Reflect.deleteProperty(process.env, 'NODE_OPTIONS');
      else process.env.NODE_OPTIONS = NODE_OPTIONS;
      Reflect.deleteProperty(g, '__embedded');
    }
  });

  it('points an eval throw diagnostic at the ThrowStatement after earlier code', async () => {
    const vfs = new MemoryFsSync();
    const source = "const x=1; throw new Error('x')";
    let thrown: unknown;

    try {
      await runNodeEntry({
        kind: 'eval',
        vfs,
        cwd: '/work',
        source,
        print: false,
      });
    } catch (error) {
      thrown = error;
    }

    expect(formatFatalReport(thrown)).toBe(
      `[eval]:1\nconst x=1; throw new Error('x')\n           ^\n\nError: x\n    at [eval]:1:18\n${FATAL_TRAILER}`,
    );
  });

  it('preserves a runtime-owned SyntaxError prelude before the eval user frame', async () => {
    const vfs = new MemoryFsSync();
    let thrown: unknown;

    try {
      await runNodeEntry({
        kind: 'eval',
        vfs,
        cwd: '/work',
        source: "JSON.parse('{')",
        print: false,
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(SyntaxError);
    expect(formatFatalReport(thrown)).toBe(
      `SyntaxError: Expected property name or '}' in JSON at position 1 (line 1 column 2)\n    at JSON.parse (<anonymous>)\n    at [eval]:1:6\n${FATAL_TRAILER}`,
    );
  });

  it('uses process terminal capabilities captured before eval mutates the global', async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exits: number[] = [];
    const proc = {
      stdout: { write: (chunk: string) => stdout.push(chunk) },
      stderr: { write: (chunk: string) => stderr.push(chunk) },
      exit(code: number) {
        exits.push(code);
        throw Object.assign(new Error(`process.exit(${String(code)})`), {
          code: 'RIFTY_PROCESS_EXIT',
          exitCode: code,
        });
      },
    };
    Object.defineProperty(globalThis, 'process', {
      configurable: true,
      writable: true,
      value: proc,
    });
    // `-p` prints through the global console, installed as every host does (`node-entry-main`).
    onTestFinished(
      installConsole({ stdout: (t) => proc.stdout.write(t), stderr: (t) => proc.stderr.write(t) }),
    );

    await runNodeEntry({
      kind: 'eval',
      vfs: new MemoryFsSync(),
      cwd: '/work',
      source: 'globalThis.process={poisoned:true};42',
      print: true,
    });
    expect(beginNodeEvalUnhandled(new Error('later'), 'uncaught-error')).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(stdout).toEqual(['42\n']);
    expect(stderr).toHaveLength(1);
    expect(stderr[0]).toContain('Error: later');
    expect(exits).toEqual([1]);
  });

  it('reports print failure through captured stderr before exiting 1', async () => {
    const printFailure = new Error('stdout failed');
    const stderr: string[] = [];
    const exits: number[] = [];
    const proc = {
      stdout: {
        write(_chunk: string) {
          throw printFailure;
        },
      },
      stderr: { write: (chunk: string) => stderr.push(chunk) },
      exit(code: number) {
        exits.push(code);
        throw Object.assign(new Error(`process.exit(${String(code)})`), {
          code: 'RIFTY_PROCESS_EXIT',
          exitCode: code,
        });
      },
    };
    Object.defineProperty(globalThis, 'process', {
      configurable: true,
      writable: true,
      value: proc,
    });
    onTestFinished(
      installConsole({ stdout: (t) => proc.stdout.write(t), stderr: (t) => proc.stderr.write(t) }),
    );

    await runNodeEntry({
      kind: 'eval',
      vfs: new MemoryFsSync(),
      cwd: '/work',
      source: '42',
      print: true,
    });
    expect(beginNodeEvalUnhandled(new Error('later'), 'uncaught-error')).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(stderr).toHaveLength(1);
    expect(stderr[0]).toContain('Error: stdout failed');
    expect(exits).toEqual([1]);
  });

  it('direct eval fatal posts control:self-exit even with sealOutput and a competing queued exit', async () => {
    const ipc = new MessageChannel();
    const frames: unknown[] = [];
    const stdout: string[] = [];
    const stderr: string[] = [];
    let seals = 0;
    let flushed: (() => void) | undefined;
    ipc.port2.onmessage = (event) => {
      if (event.data === 'flush') flushed?.();
      else frames.push(event.data);
    };
    ipc.port2.start();
    const flush = () =>
      new Promise<void>((resolve) => {
        flushed = resolve;
        ipc.port1.postMessage('flush');
      });
    const spec: KernelProcessSpec = {
      pid: 2,
      ppid: 1,
      argv: ['node', '-p', '42'],
      env: {},
      cwd: '/work',
      stdio: {
        stdout: { write: (bytes: Uint8Array) => stdout.push(new TextDecoder().decode(bytes)) },
        stderr: { write: (bytes: Uint8Array) => stderr.push(new TextDecoder().decode(bytes)) },
        stdin: new MessageChannel().port1,
        ipc: ipc.port1,
      },
      sealOutput: () => {
        seals++;
      },
    };
    const proc = installNodeProcessShim(spec);
    onTestFinished(
      installConsole({ stdout: (t) => proc.stdout.write(t), stderr: (t) => proc.stderr.write(t) }),
    );
    let competing: Promise<void> | undefined;
    proc.once('exit', () => {
      competing = Promise.resolve().then(() => {
        expect(() => proc.exit(0)).toThrow();
      });
    });

    await runNodeEntry({
      kind: 'eval',
      vfs: new MemoryFsSync(),
      cwd: '/work',
      source: '42',
      print: true,
    });
    expect(handleRealmUncaughtError(new Error('microtask later'))).toBe(true);
    await competing;
    await Promise.resolve();
    await Promise.resolve();
    await flush();

    expect(stdout).toEqual(['42\n']);
    expect(stderr.join('')).toContain('Error: microtask later');
    expect(seals).toBe(0);
    expect(frames).toEqual([{ kind: 'control:self-exit', code: 1 }]);
  });

  it('does not treat a plain script exported Promise as a process-lifecycle handle', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/script.cjs': 'module.exports.__promise = new Promise(() => {});\n',
    });

    const result = await Promise.race([
      runNodeEntry({ vfs, entryPath: '/work/script.cjs', cwd: '/work' }).then(
        () => 'resolved' as const,
      ),
      new Promise<'timed-out'>((resolve) => setTimeout(() => resolve('timed-out'), 50)),
    ]);

    expect(result).toBe('resolved');
  });

  it('throws a loud, named error when a .bin shim is not a recognizable launcher (never a silent no-op)', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ '/proj/node_modules/.bin/weird': 'not a launcher\n' });

    await expect(
      runNodeEntry({ vfs, entryPath: '/proj/node_modules/.bin/weird', cwd: '/proj', bin: true }),
    ).rejects.toThrow(/launcher/);
  });

  it('reshapes a missing ENTRY into a Node-faithful MODULE_NOT_FOUND (requireStack [], printed form)', async () => {
    // Node's text, not rifty's `ModuleLoadError` name. The entry has no requirer: no `Require stack:`.
    const vfs = new MemoryFsSync();
    vfs.mkdirSync('/w', { recursive: true });

    let thrown: unknown;
    try {
      await runNodeEntry({ vfs, entryPath: '/w/nope.js', cwd: '/w' });
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(Error);
    const err = thrown as Error & { code?: string; requireStack?: readonly string[] };
    expect(err.code).toBe('MODULE_NOT_FOUND');
    expect(err.requireStack).toEqual([]);
    expect(formatFatalReport(err)).toBe(
      `Error: Cannot find module '/w/nope.js' {\n  code: 'MODULE_NOT_FOUND',\n  requireStack: []\n}\n${FATAL_TRAILER}`,
    );
  });

  it("reports an ES module's missing import with Node's error, not the CommonJS one", async () => {
    // The entry miss above keeps MODULE_NOT_FOUND: Node runs a missing `.mjs` through its CommonJS loader.
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ '/w/app.mjs': "import './missing.mjs';\n" });
    await expect(runNodeEntry({ vfs, entryPath: '/w/app.mjs', cwd: '/w' })).rejects.toMatchObject({
      name: 'Error',
      code: 'ERR_MODULE_NOT_FOUND',
      message: "Cannot find module '/w/missing.mjs' imported from /w/app.mjs",
      url: 'file:///w/missing.mjs',
    });
  });

  it('reshapes a NESTED require miss with a Node-faithful Require-stack block + populated requireStack', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ '/w/app.js': "require('./gone.js');\n" });

    let thrown: unknown;
    try {
      await runNodeEntry({ vfs, entryPath: '/w/app.js', cwd: '/w' });
    } catch (e) {
      thrown = e;
    }

    const err = thrown as Error & { code?: string; requireStack?: readonly string[] };
    expect(err.code).toBe('MODULE_NOT_FOUND');
    expect(err.requireStack).toEqual(['/w/app.js']);
    expect(formatFatalReport(err)).toBe(
      `Error: Cannot find module './gone.js'
Require stack:
- /w/app.js {
  code: 'MODULE_NOT_FOUND',
  requireStack: [ '/w/app.js' ]
}
${FATAL_TRAILER}`,
    );
  });

  // Regression: a Node entry may call `module.createRequire(import.meta.url)`
  // (Rolldown's `wasi-worker.mjs` does, in a worker_threads pthread realm).
  // `runNodeEntry` must publish a `createRequire` impl backed by its loader, else
  // `createRequire` throws "no loader registered".
  it('registers a `createRequire` impl backed by the entry loader', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/dep.js': 'module.exports = { answer: 42 };\n',
      '/work/main.js': 'module.exports = {};\n',
    });
    await runNodeEntry({ vfs, entryPath: '/work/main.js', cwd: '/work' });

    // createRequire is now wired for this realm — resolve a sibling CJS module.
    const req = createRequire('/work/main.js') as (id: string) => { answer: number };
    expect(req('./dep.js').answer).toBe(42);
  });

  it('honors createRequire extension hooks that compile replacement CJS source', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/main.mjs': `
        import { createRequire } from 'node:module';
        const req = createRequire(import.meta.url);
        const target = req.resolve('./vite.config.js');
        const defaultLoader = req.extensions['.js'];
        req.extensions['.js'] = (module, filename) => {
          if (filename === target) {
            module._compile(
              "module.exports = { source: 'bundled', dep: require('./dep.js') };",
              filename,
            );
          } else {
            defaultLoader(module, filename);
          }
        };
        delete req.cache[target];
        try {
          globalThis.__riftyRequireExtensionResult = req('./vite.config.js');
        } finally {
          req.extensions['.js'] = defaultLoader;
          delete req.cache[target];
        }
      `,
      '/work/vite.config.js': 'export default { source: "original" };\n',
      '/work/dep.js': 'module.exports = "dep";\n',
    });

    Reflect.deleteProperty(globalThis, '__riftyRequireExtensionResult');
    try {
      await runNodeEntry({ vfs, entryPath: '/work/main.mjs', cwd: '/work' });
      expect(
        (globalThis as { __riftyRequireExtensionResult?: unknown }).__riftyRequireExtensionResult,
      ).toEqual({ source: 'bundled', dep: 'dep' });
    } finally {
      Reflect.deleteProperty(globalThis, '__riftyRequireExtensionResult');
    }
  });
});
