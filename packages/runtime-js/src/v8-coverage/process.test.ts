// The files themselves, of real programs against Node's: tests/browser-unit/coverage-v8.spec.ts.
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, expect, it, vi } from 'vitest';
import '../builtins/index.ts';
import util from '../builtins/util.ts';
import { coverage } from '../module-loader/coverage-edits.ts';
import { coverProcess } from './process.ts';

afterEach(() => {
  coverage.process?.stop();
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
  const { vfs, cover } = measured();
  cover();
  coverage.process?.write();
  coverage.process?.write();
  coverage.process?.stop();
  coverage.process?.write();
  expect(vfs.readdirSync('/cov')).toHaveLength(2);
  expect(coverage).toMatchObject({ edits: undefined, of: undefined, process: undefined });
});

it('what a program made of the globals has no part in it', () => {
  const { vfs, told, cover } = measured();
  cover();
  vi.spyOn(JSON, 'stringify').mockReturnValue('stubbed');
  vi.spyOn(Date, 'now').mockImplementation(() => {
    throw new Error('stubbed');
  });
  vi.stubGlobal('performance', undefined);
  vi.stubGlobal('TextEncoder', undefined);
  try {
    coverage.process?.write();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
  const [file] = vfs.readdirSync('/cov');
  expect(JSON.parse(new TextDecoder().decode(vfs.readFileBytesSync(`/cov/${file?.name}`)))).toEqual(
    {
      result: [],
      timestamp: expect.any(Number),
    },
  );
  expect(told).toEqual([]);
});

it('a directory that cannot be made is told of, and the program goes on', () => {
  const { told, cover } = measured({ '/cov': 'a file' });
  cover();
  coverage.process?.write();
  expect(told).toEqual([
    expect.stringMatching(/^ENOTDIR: Failed to write file \/cov\/coverage-7-\d+-0\.json\n$/),
  ]);
});

// This is part of `node-members.js`, which any program reads at its first `util.parseArgs`.
it('a program that took the globals away still has the members beside it', () => {
  const { parseArgs } = util as unknown as { parseArgs(config: object): object };
  vi.stubGlobal('performance', undefined);
  vi.stubGlobal('TextEncoder', undefined);
  try {
    expect(parseArgs({ args: [] })).toEqual({ values: {}, positionals: [] });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('a second program of the realm is refused by name', () => {
  const { cover } = measured();
  cover();
  expect(cover).toThrow('Not implemented: NODE_V8_COVERAGE (one measured program of a realm');
});
