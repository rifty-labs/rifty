// A program that asks for no coverage pays one look at an empty slot for a text it runs.
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { coverage } from '../module-loader/coverage-edits.ts';
import { createModuleLoader } from '../module-loader/loader.ts';

const slot = Object.getOwnPropertyDescriptor(coverage, 'edits') as PropertyDescriptor;
afterEach(() => void Object.defineProperty(coverage, 'edits', slot));

it('loads and runs modules with nothing but that look', async () => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/a.mjs':
      "import b from './b.cjs'; export const f = (x) => (x ? b : 0); globalThis.__text = `${f}`;",
    '/b.cjs': 'module.exports = function g(x) { return x ? 1 : 2; };',
  });
  let looks = 0;
  Object.defineProperty(coverage, 'edits', { configurable: true, get: () => void looks++ });
  const loader = createModuleLoader(vfs);
  const { default: g } = (await loader.import('./b.cjs', '/entry.js')) as { default: () => 1 };
  expect(`${g}`).toBe('function g(x) { return x ? 1 : 2; }');
  expect(looks).toBe(1);
  await loader.import('./a.mjs', '/entry.js');
  expect((globalThis as { __text?: string }).__text).not.toMatch(/ª|undefined/);
  expect(looks).toBe(3);
});
