/** `vm-engine.js` as a file (ADR-0640): what reads it, what a missing or broken one says, and that the next use reads again. */
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const FILE = fileURLToPath(
  new URL('../../src/builtins/vm/generated/vm-engine.js', import.meta.url),
);
const realm = globalThis as Record<string, unknown>;

let vm: typeof import('../../src/builtins/vm/index.ts');
let directory: string;
beforeEach(async () => {
  vi.resetModules(); // a program's realm: nothing read yet
  directory = mkdtempSync(join(tmpdir(), 'vm-engine-'));
  realm.__RIFTY_ASSETS_URL = directory;
  realm.__RIFTY_VM_ENGINE = 'host';
  vm = await import('../../src/builtins/vm/index.ts');
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
  realm.__RIFTY_ASSETS_URL = undefined;
  realm.__RIFTY_VM_ENGINE = undefined;
});

const failure = (reason: string) =>
  `rifty: node:vm could not load vm-engine.js (${directory}/vm-engine.js): ${reason}`;
const put = () => copyFileSync(FILE, join(directory, 'vm-engine.js'));

it('is read by the first context or script, not by runInThisContext', () => {
  expect(vm.runInThisContext('1 + 1')).toBe(2);
  expect(vm.isContext({})).toBe(false);
  for (const use of [
    () => vm.createContext({}),
    () => new vm.Script('1'),
    () => vm.runInNewContext('1'),
  ])
    expect(use).toThrow(failure('ENOENT'));
  put();
  expect(vm.runInNewContext('x + 1', { x: 1 })).toBe(2);
  rmSync(join(directory, 'vm-engine.js'));
  expect(vm.runInNewContext('x + 2', { x: 1 })).toBe(3);
});

it.each([
  ['an HTML fallback page', '<!doctype html>', 'Unexpected token'],
  ['a cut file', 'var engine=(()=>{', ''],
])('%s fails by name', (_name, text, reason) => {
  writeFileSync(join(directory, 'vm-engine.js'), text);
  expect(() => vm.runInNewContext('1')).toThrow(failure(reason));
  put();
  expect(vm.runInNewContext('1')).toBe(1);
});

it('a context made after the program changed its globals has the engine’s own', () => {
  put();
  const { now } = Date;
  const { random } = Math;
  Date.now = () => 7;
  Math.random = () => 8;
  try {
    expect(vm.runInNewContext('Date.now() === 7 || Math.random() === 8')).toBe(false);
  } finally {
    Date.now = now;
    Math.random = random;
  }
});

it('a syntax error reads it, and without it is still a SyntaxError that names the file', async () => {
  const { createModuleLoader } = await import('../../src/module-loader/index.ts');
  const { MemoryFsSync } = await import('@riftydev/vfs/internal');
  const { fatalSource } = await import('../../src/builtins/fatal-source.ts');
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
  const { createModuleLoader } = await import('../../src/module-loader/index.ts');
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
  const { projectNodeEvalError } = await import('../../src/module-loader/node-eval-error.ts');
  const error = new SyntaxError('mine');
  expect(projectNodeEvalError(error, 'throw 1')).toBe(error);
  expect(error.stack).toMatch(/^SyntaxError: mine/);
});
