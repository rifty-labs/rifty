// The files themselves, of real programs against Node's: tests/browser-unit/coverage-v8.spec.ts.
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, expect, it, vi } from 'vitest';
import { coverage } from '../module-loader/coverage-edits.ts';
import { coverProcess } from './process.ts';

afterEach(() => {
  coverage.process?.stop();
  vi.useRealTimers();
});
function measured(files: Record<string, string> = {}) {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/a.txt': '', ...files });
  const told: string[] = [];
  const of = { pid: 7 };
  const cover = () =>
    coverProcess({
      of,
      vfs,
      directory: '/cov',
      threadId: () => 0,
      sourceMaps: () => undefined,
      tell: (text) => void told.push(text),
    });
  return { vfs, told, cover };
}

it('two of one millisecond are two files, and none is written after the stop', () => {
  vi.useFakeTimers({ now: 1000 });
  const { vfs, cover } = measured();
  cover();
  coverage.process?.write();
  coverage.process?.write();
  coverage.process?.stop();
  coverage.process?.write();
  expect(
    vfs
      .readdirSync('/cov')
      .map(({ name }) => name)
      .sort(),
  ).toEqual(['coverage-7-1000-0.json', 'coverage-7-1001-0.json']);
  expect(coverage).toMatchObject({ edits: undefined, of: undefined, process: undefined });
});

it('a directory that cannot be made is told of, and the program goes on', () => {
  vi.useFakeTimers({ now: 1000 });
  const { told, cover } = measured({ '/cov': 'a file' });
  cover();
  coverage.process?.write();
  expect(told).toEqual(['ENOTDIR: Failed to write file /cov/coverage-7-1000-0.json\n']);
});

it('a second program of the realm is refused by name', () => {
  const { cover } = measured();
  cover();
  expect(cover).toThrow('Not implemented: NODE_V8_COVERAGE (one measured program of a realm');
});
