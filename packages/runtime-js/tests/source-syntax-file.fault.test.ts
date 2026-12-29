/** The words and the place of a syntax error are in `node-options.js` (ADR-0640): what a missing one costs. */
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const FILE = fileURLToPath(
  new URL('../src/internal/node-options/generated/node-options.js', import.meta.url),
);
const realm = globalThis as Record<string, unknown>;

let directory: string;
beforeEach(() => {
  vi.resetModules(); // a program's realm: nothing read yet
  directory = mkdtempSync(join(tmpdir(), 'source-syntax-'));
  realm.__RIFTY_ASSETS_URL = directory;
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
  realm.__RIFTY_ASSETS_URL = undefined;
});
const put = () => copyFileSync(FILE, join(directory, 'node-options.js'));

it('a syntax error reads it, and without it is still a SyntaxError that names the file', async () => {
  const { createModuleLoader } = await import('../src/module-loader/index.ts');
  const { MemoryFsSync } = await import('@riftydev/vfs/internal');
  const { fatalSource } = await import('../src/builtins/fatal-source.ts');
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/colon.cjs': 'let x = :;',
    // Quadratic work on it meets the hang guard.
    '/regexp.cjs': `const re = /${'a'.repeat(1 << 20)}(/;`,
    '/a.cjs': 'let x = ;',
    '/a.mjs': 'export {};\nlet x = ;',
  });
  const { require, import: load } = createModuleLoader(vfs);
  const caught = async (use: () => unknown) => {
    const error = (await Promise.resolve()
      .then(use)
      .catch((thrown: unknown) => thrown)) as Error;
    expect(error).toBeInstanceOf(SyntaxError);
    return `${fatalSource(error)}${error.stack?.split('\n    at ')[0]}`;
  };
  const cjs = () => caught(() => require('/a.cjs', '/main.cjs'));
  const esm = () => caught(() => load('/a.mjs', '/main.mjs'));
  expect(await cjs()).toBe("/a.cjs\n\nSyntaxError: Unexpected token ';'");
  expect(await esm()).toBe('file:///a.mjs:2\nSyntaxError: Unexpected token');
  expect(await caught(() => require('/colon.cjs', '/main.cjs'))).toBe(
    "/colon.cjs\n\nSyntaxError: Unexpected token ':'",
  );
  expect(await caught(() => require('/regexp.cjs', '/main.cjs'))).toContain('Unterminated group');
  put();
  expect(await cjs()).toBe("/a.cjs:1\nlet x = ;\n        ^\n\nSyntaxError: Unexpected token ';'");
  expect(await esm()).toBe(
    "file:///a.mjs:2\nlet x = ;\n        ^\nSyntaxError: Unexpected token ';'",
  );
});

it('a text V8 takes and rifty does not is a gap that names the file; a wide line takes no time', async () => {
  put();
  const { createModuleLoader } = await import('../src/module-loader/index.ts');
  const { MemoryFsSync } = await import('@riftydev/vfs/internal');
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/late.mjs': 'export function update() { f()++; }',
    '/meta.mjs': 'const url = import.meta.url; export function f() { g()++; }',
    '/phase.mjs': "import source w from './e.wasm';",
    '/late.cjs': 'function update() { f()++; } // import',
    '/wide.cjs': `'1' + ${' '.repeat(256_000)}+ a = 2;`,
  });
  const { require, import: load } = createModuleLoader(vfs);
  await expect(load('/late.mjs', '/main.mjs')).rejects.toThrow(
    'Not implemented: module-loader.syntax (file:///late.mjs: ',
  );
  await expect(load('/meta.mjs', '/main.mjs')).rejects.toThrow('module-loader.syntax');
  await expect(load('/phase.mjs', '/main.mjs')).rejects.toThrow('module-loader.syntax');
  expect(() => require('/late.cjs', '/main.cjs')).toThrow(
    'Not implemented: module-loader.syntax (/late.cjs: ',
  );
  // Quadratic work on it takes over a minute: the hang guard's.
  expect(() => require('/wide.cjs', '/main.cjs')).toThrow('Invalid left-hand side in assignment');
});

it('without it an error of `-e` is the program\u2019s own, without its place', async () => {
  const { projectNodeEvalError } = await import('../src/module-loader/node-eval-error.ts');
  const error = new SyntaxError('mine');
  expect(projectNodeEvalError(error, 'throw 1')).toBe(error);
  expect(error.stack).toMatch(/^SyntaxError: mine/);
});
