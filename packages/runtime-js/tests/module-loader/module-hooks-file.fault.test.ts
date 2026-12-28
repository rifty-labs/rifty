/** `module-hooks.js` as a file (ADR-0640): what reads it, what a missing or broken one says, and that the next registration reads again. */
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const FILE = fileURLToPath(
  new URL('../../src/module-loader/generated/module-hooks.js', import.meta.url),
);
const TEXT = readFileSync(FILE, 'utf8');
const realm = globalThis as Record<string, unknown>;

let loader: import('../../src/module-loader/loader.ts').ModuleLoader;
let directory: string;
beforeEach(async () => {
  vi.resetModules(); // a program's realm: nothing read yet
  directory = mkdtempSync(join(tmpdir(), 'module-hooks-'));
  realm.__RIFTY_ASSETS_URL = directory;
  await import('../../src/builtins/index.ts');
  const { createModuleLoader } = await import('../../src/module-loader/loader.ts');
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/entry.js': '',
    '/a.cjs': 'exports.a = 1;',
    '/c.cjs': '',
    '/b.mjs': "import a from './a.cjs'; export default a.a + 1;",
    '/hooks.cjs': `
      const { registerHooks } = require('node:module');
      exports.register = (hooks) => registerHooks(hooks);
      exports.count = () => { let n = 0; registerHooks({ resolve: (s, c, next) => (n++, next(s, c)) }); return () => n; };
      exports.load = (id) => require(id);
      exports.resolve = (...args) => require.resolve(...args);`,
  });
  loader = createModuleLoader(vfs, { cwd: '/entry.js' });
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
  realm.__RIFTY_ASSETS_URL = undefined;
});

interface Hooks {
  register(hooks?: unknown): unknown;
  count(): () => number;
  load(id: string): unknown;
  resolve(id: string, options?: { paths: string[] }): string;
}
const failure = (reason: string) =>
  `rifty: node:module could not load module-hooks.js (${directory}/module-hooks.js): ${reason}`;
const put = () => copyFileSync(FILE, join(directory, 'module-hooks.js'));

it('is read by the first registration only; one that fails leaves the loader without hooks', async () => {
  const hooks = loader.require('./hooks.cjs') as Hooks;
  expect(((await loader.import('./b.mjs')) as { default: number }).default).toBe(2);
  loader.invalidate('/b.mjs');
  loader.invalidate();
  expect(() => hooks.count()).toThrow(failure('ENOENT'));
  expect(hooks.load('./a.cjs')).toEqual({ a: 1 });
  put();
  const seen = hooks.count();
  hooks.load('./a.cjs'); // Node `relativeResolveCache`, handed over at the first registration
  expect(seen()).toBe(0);
  hooks.load('./c.cjs');
  expect(seen()).toBe(1);
  rmSync(join(directory, 'module-hooks.js'));
  const again = hooks.count();
  hooks.load('node:fs');
  expect([seen(), again()]).toEqual([2, 1]);
});

it('`require.resolve` reads it for `paths` only; without the file that call fails by name', () => {
  const hooks = loader.require('./hooks.cjs') as Hooks;
  expect(hooks.resolve('./a.cjs')).toBe('/a.cjs');
  const paths = ['/'];
  expect(() => hooks.resolve('./a.cjs', { paths })).toThrow(failure('ENOENT'));
  expect(hooks.load('./a.cjs')).toEqual({ a: 1 });
  put();
  expect(hooks.resolve('./a.cjs', { paths })).toBe('/a.cjs');
  rmSync(join(directory, 'module-hooks.js'));
  expect(hooks.resolve('./c.cjs', { paths })).toBe('/c.cjs');
});

it.each([
  ['an HTML fallback page', '<!doctype html>', 'Unexpected token'],
  ['a cut file', 'var engine=(()=>{', ''],
  ['another script', '1;', 'not the file'],
  [
    'the file cut in its last statement',
    TEXT.slice(0, TEXT.lastIndexOf('module.exports') + 16),
    'Unexpected end of input',
  ],
])('%s fails by name', (_name, text, reason) => {
  const hooks = loader.require('./hooks.cjs') as Hooks;
  writeFileSync(join(directory, 'module-hooks.js'), text);
  expect(() => hooks.count()).toThrow(failure(reason));
  put();
  expect(() => hooks.register({ load: 1 })).toThrow(
    'The "hooks.load" property must be of type function',
  );
  expect(hooks.count()()).toBe(0);
});
