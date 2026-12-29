/** `fs-cp.js`, `node-comparisons.js`, `node-options.js` and `watch-mode.js` as files (ADR-0640): what reads each, what a missing or broken one says in every form of the API, and that the next call reads again. */
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const at = (path: string) => fileURLToPath(new URL(`../src/builtins/${path}`, import.meta.url));
const realm = globalThis as Record<string, unknown>;

let load: (name: string) => unknown;
let directory: string;
beforeEach(async () => {
  vi.resetModules(); // a program's realm: nothing read yet
  directory = mkdtempSync(join(tmpdir(), 'first-use-'));
  realm.__RIFTY_ASSETS_URL = directory;
  const { loadBuiltin } = await import('../src/builtins/index.ts');
  const { setSyncMirror } = await import('../src/builtins/fs-sync-mirror.ts');
  const { MemoryFsSync } = await import('@riftydev/vfs/internal');
  const store = new MemoryFsSync();
  store.loadFixture({ '/from/a.txt': 'a', '/from/b/c.txt': 'c' });
  setSyncMirror(store);
  load = loadBuiltin as typeof load;
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
  realm.__RIFTY_ASSETS_URL = undefined;
});

const failure = (neededBy: string, file: string, reason: string) =>
  `rifty: ${neededBy} could not load ${file} (${directory}/${file}): ${reason}`;
const broken = (text: string, last: string, cut: string) =>
  [
    ['an HTML fallback page', '<!doctype html>', 'Unexpected token'],
    ['a cut file', 'var engine=(()=>{', ''],
    ['another script', '1;', 'not the file'],
    [
      'the file cut in its last statement',
      text.slice(0, text.lastIndexOf(last) + last.length),
      cut,
    ],
  ] as const;

describe('fs-cp.js', () => {
  const FILE = at('fs-cp/generated/fs-cp.js');
  const fsOf = () => load('fs') as typeof import('node:fs');
  const messages = async (fs: typeof import('node:fs')): Promise<string[]> => {
    const said: string[] = [];
    try {
      fs.cpSync('/from', '/to', { recursive: true });
    } catch (error) {
      said.push((error as Error).message);
    }
    await new Promise<void>((resolve) =>
      fs.cp('/from', '/to', { recursive: true }, (error) => {
        if (error) said.push(error.message);
        resolve();
      }),
    );
    await fs.promises.cp('/from', '/to', { recursive: true }).catch((error: Error) => {
      said.push(error.message);
    });
    return said;
  };

  it('is read by the first copy of a tree, not by copyFile', async () => {
    const fs = fsOf();
    fs.copyFileSync('/from/a.txt', '/a.txt');
    for (const message of await messages(fs))
      expect(message).toContain(failure('fs.cp()', 'fs-cp.js', 'ENOENT'));
    expect(fs.existsSync('/to')).toBe(false);
    copyFileSync(FILE, join(directory, 'fs-cp.js'));
    fs.cpSync('/from', '/to', { recursive: true });
    rmSync(join(directory, 'fs-cp.js')); // not asked for again
    await fs.promises.cp('/from', '/again', { recursive: true });
    expect([
      fs.readFileSync('/to/b/c.txt', 'utf8'),
      fs.readFileSync('/again/b/c.txt', 'utf8'),
    ]).toEqual(['c', 'c']);
  });

  it.each(broken(readFileSync(FILE, 'utf8'), 'module.exports=c', 'Unexpected end of input'))(
    '%s fails by name',
    async (_name, text, reason) => {
      const fs = fsOf();
      writeFileSync(join(directory, 'fs-cp.js'), text);
      const said = await messages(fs);
      expect(said.length).toBe(3);
      for (const message of said) expect(message).toContain(failure('fs.cp()', 'fs-cp.js', reason));
      expect(fs.existsSync('/to')).toBe(false);
      copyFileSync(FILE, join(directory, 'fs-cp.js'));
      fs.cpSync('/from', '/to', { recursive: true });
      expect(fs.readFileSync('/to/a.txt', 'utf8')).toBe('a');
    },
  );
});

describe('node-comparisons.js', () => {
  const FILE = at('deep-equal/generated/node-comparisons.js');
  const NAME = 'assert.deepEqual / util.isDeepStrictEqual';
  const open = () => {
    copyFileSync(at('node-assert/generated/node-assert.js'), join(directory, 'node-assert.js'));
    const assert = load('assert') as typeof import('node:assert');
    const util = load('util') as typeof import('node:util');
    const calls: Record<string, () => unknown> = {
      isDeepStrictEqual: () => util.isDeepStrictEqual({ a: 1 }, { a: 1 }),
      deepEqual: () => assert.deepEqual({ a: 1 }, { a: 1 }),
      deepStrictEqual: () => assert.deepStrictEqual({ a: 1 }, { a: 1 }),
      partialDeepStrictEqual: () => assert.partialDeepStrictEqual({ a: 1 }, { a: 1 }),
      throws: () =>
        assert.throws(
          () => {
            throw Object.assign(new Error('x'), { code: 'A' });
          },
          { code: 'A' },
        ),
    };
    return { assert, calls };
  };

  it('is read by the first deep comparison, not by assert or util, once', () => {
    const { assert, calls } = open();
    assert.equal(1, 1);
    assert.strictEqual('a', 'a');
    for (const call of Object.values(calls))
      expect(call).toThrow(failure(NAME, 'node-comparisons.js', 'ENOENT'));
    copyFileSync(FILE, join(directory, 'node-comparisons.js'));
    expect(calls.isDeepStrictEqual?.()).toBe(true);
    rmSync(join(directory, 'node-comparisons.js')); // not asked for again
    for (const call of Object.values(calls)) expect(call).not.toThrow();
  });

  it.each(broken(readFileSync(FILE, 'utf8'), 'host.process)', "Unexpected token ')'"))(
    '%s fails by name',
    (_name, text, reason) => {
      const { calls } = open();
      writeFileSync(join(directory, 'node-comparisons.js'), text);
      for (const call of Object.values(calls))
        expect(call).toThrow(failure(NAME, 'node-comparisons.js', reason));
      copyFileSync(FILE, join(directory, 'node-comparisons.js'));
      for (const call of Object.values(calls)) expect(call).not.toThrow();
    },
  );
});

describe('node-options.js', () => {
  const FILE = at('../internal/node-options/generated/node-options.js');
  const NAME =
    'an option of node, NODE_OPTIONS, process.allowedNodeEnvironmentFlags or a .env file';
  const open = async () => {
    const line = await import('../src/internal/node-command-line.ts');
    const { classifyNodeInvocation } = await import('../src/node-cli-invocation.ts');
    const { allowedNodeEnvironmentFlags: flags } = await import(
      '../src/internal/node-environment-flags.ts'
    );
    const calls: Record<string, () => unknown> = {
      'node -e': () => classifyNodeInvocation(['-e', '1']),
      NODE_OPTIONS: () => line.parseNodeCommandLine(['a.js'], '--no-warnings'),
      'execArgv of a Worker': () => line.parseWorkerExecArgv(['--no-warnings']),
      'util.parseEnv': () => (load('util') as typeof import('node:util')).parseEnv('A=1'),
      'NODE_OPTIONS of a Worker': () => line.parseWorkerNodeOptions('--no-warnings'),
      has: () => flags.has('--no-warnings'),
      size: () => flags.size,
      values: () => [...flags],
      forEach: () => Reflect.apply(flags.forEach, flags, [() => {}]),
    };
    return { line, classifyNodeInvocation, flags, calls };
  };

  it('is read by the first option, not by a line without one', async () => {
    const { line, classifyNodeInvocation, flags, calls } = await open();
    expect(classifyNodeInvocation(['a.js', '-e', '--x'])).toEqual({
      kind: 'entry',
      arg: 'a.js',
      scriptArgs: ['-e', '--x'],
    });
    expect(classifyNodeInvocation(['-'])).toMatchObject({ kind: 'eval', fromStdin: true });
    expect(classifyNodeInvocation([])).toMatchObject({ kind: 'eval', fromStdin: true });
    expect(line.parseWorkerExecArgv([]).error).toBe(null);
    expect([flags instanceof Set, flags.add('--x') === flags]).toEqual([true, true]);
    for (const call of Object.values(calls))
      expect(call).toThrow(failure(NAME, 'node-options.js', 'ENOENT'));
    copyFileSync(FILE, join(directory, 'node-options.js'));
    expect(calls['node -e']?.()).toMatchObject({
      kind: 'eval',
      source: '1',
      execArgv: ['-e', '1'],
    });
    rmSync(join(directory, 'node-options.js')); // not asked for again
    for (const call of Object.values(calls)) expect(call).not.toThrow();
  });

  it('reads a line without options as the file does', async () => {
    const { line } = await open();
    const { nodeOptions } = await import('../src/internal/node-options/options.ts');
    for (const args of [[], [''], ['-'], ['a.js'], ['a.js', '--x'], ['-', '-e'], ['é', '-']]) {
      expect(line.parseNodeCommandLine(args)).toEqual(nodeOptions.parseNodeCommandLine(args));
      expect(line.parseNodeCommandLine(args, '')).toEqual(
        nodeOptions.parseNodeCommandLine(args, ''),
      );
      const { error, gap, execArgv } = nodeOptions.parseWorkerExecArgv(args);
      expect(line.parseWorkerExecArgv(args)).toMatchObject({ error, gap, execArgv });
    }
  });

  it.each(broken(readFileSync(FILE, 'utf8'), 'module.exports=n', 'Unexpected end of input'))(
    '%s fails by name',
    async (_name, text, reason) => {
      const { calls } = await open();
      writeFileSync(join(directory, 'node-options.js'), text);
      for (const call of Object.values(calls))
        expect(call).toThrow(failure(NAME, 'node-options.js', reason));
      copyFileSync(FILE, join(directory, 'node-options.js'));
      for (const call of Object.values(calls)) expect(call).not.toThrow();
    },
  );
});

describe('FileHandle, in node-members.js', () => {
  const FILE = at('node-members/generated/node-members.js');

  it('is read by the first fs.promises.open; without it none is opened or made', async () => {
    const fs = load('fs') as typeof import('node:fs');
    expect(await fs.promises.readFile('/from/a.txt', 'utf8')).toBe('a');
    const failed =
      '`fs.promises.open`, `url.parse`, `util.parseArgs`, `cluster` or a rare member of';
    for (let i = 0; i < 2; i++)
      await expect(fs.promises.open('/new.txt', 'w')).rejects.toThrow(failed);
    expect(fs.existsSync('/new.txt')).toBe(false);
    copyFileSync(FILE, join(directory, 'node-members.js'));
    const handle = await fs.promises.open('/new.txt', 'w+');
    rmSync(join(directory, 'node-members.js')); // not asked for again
    await fs.promises.writeFile(handle, 'text');
    await handle.close();
    const again = await fs.promises.open('/new.txt');
    expect([await fs.promises.readFile(again, 'utf8'), again.constructor.name]).toEqual([
      'text',
      'FileHandle',
    ]);
    await again.close();
  });
});

describe('watch-mode.js', () => {
  const FILE = at('watch-mode/generated/watch-mode.js');

  it('is read by the first `node --watch` or a process it started; missing or broken it fails by name', async () => {
    const { watchModeFromFile } = await import('../src/builtins/watch-mode/from-file.ts');
    const { installNodeStartupOptions } = await import('../src/internal/node-startup-options.ts');
    const { createModuleLoader } = await import('../src/module-loader/loader.ts');
    const { MemoryFsSync } = await import('@riftydev/vfs/internal');
    const failed = (reason: string) => failure('node --watch', 'watch-mode.js', reason);
    const start = () => createModuleLoader(new MemoryFsSync());
    expect(start).not.toThrow();
    installNodeStartupOptions(new Map(), 'thread');
    try {
      expect(start).toThrow(failed('ENOENT'));
    } finally {
      installNodeStartupOptions(new Map());
    }
    const text = readFileSync(FILE, 'utf8');
    for (const [, broke, reason] of broken(text, 'module.exports=w', 'Unexpected end of input')) {
      writeFileSync(join(directory, 'watch-mode.js'), broke);
      expect(watchModeFromFile).toThrow(failed(reason));
    }
    copyFileSync(FILE, join(directory, 'watch-mode.js'));
    expect(Object.keys(watchModeFromFile())).toEqual(['runWatchMode', 'reportModules']);
  });
});
