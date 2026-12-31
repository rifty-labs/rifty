/**
 * An ES module compiled again at its URL after `loader.invalidate()` (a write from the page, the
 * embedder): its map is the last compilation's, none when that one names none. Node compiles a URL once,
 * so its oracle is a fresh URL (`cases/modules/source-map-reload.case.ts`: there and for CommonJS rifty is
 * Node). A compilation that fails leaves the map of the module that stays.
 */
import { MemoryFsSync, setSyncMirror, syncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../../src/builtins/index.ts';
import { formatStackTrace } from '../../src/internal/error-stack-hook.ts';
import { createModuleLoader } from '../../src/module-loader/loader.ts';
import type { ModuleLoader } from '../../src/module-loader/loader.ts';
import * as maps from '../../src/source-maps/index.ts';

const FILE = '/app/app.mjs';
const map = (source: string) =>
  JSON.stringify({ version: 3, sources: [source], names: [], mappings: ';AACA' });
const inline = (source: string) =>
  `//# sourceMappingURL=data:application/json;base64,${btoa(map(source))}`;
/** `name` throws on line 2; `comment` is the last line. */
const build = (name: string, comment = '') =>
  `\nexport function ${name}() { return new Error('x'); }\n${comment}\n`;

type Built = Record<string, () => Error>;
let vfs: MemoryFsSync;
let loader: ModuleLoader;
const realmMirror = syncMirror();
beforeEach(() => {
  vfs = new MemoryFsSync();
  vfs.loadFixture({ [FILE]: build('first', inline('first.ts')), '/app/other.mjs': '' });
  setSyncMirror(vfs);
  loader = createModuleLoader(vfs, { cwd: '/app' });
  maps.startSourceMaps(true);
});
afterEach(() => {
  maps.startSourceMaps(false);
  setSyncMirror(realmMirror);
});

const load = async () => (await loader.import('./app.mjs', '/app/entry.mjs')) as Built;
const reload = (text: string, how: 'file' | 'all' = 'all') => {
  vfs.writeFileSync(FILE, new TextEncoder().encode(text));
  loader.invalidate(how === 'file' ? FILE : undefined);
  return load();
};
const realmHook = Error.prepareStackTrace;
/** Where the realm's stack puts the first frame. */
const place = (error: Error): string => {
  Error.prepareStackTrace = (e, trace) => formatStackTrace(e, trace);
  try {
    return /\(([^)]*)\)/.exec((error.stack as string).split('\n')[1] as string)?.[1] as string;
  } finally {
    Error.prepareStackTrace = realmHook;
  }
};
const sources = () => {
  const { findSourceMap } = loader.require('node:module', '/app/entry.cjs') as {
    findSourceMap(url: string): { payload: { sources: string[] } } | undefined;
  };
  return findSourceMap(FILE)?.payload.sources ?? 'none';
};
/** An ES module's frame without a map, as Node writes it. */
const own = () => expect.stringMatching(new RegExp(`^file://${FILE}:2:\\d+$`));

describe('an ES module built again at its URL', () => {
  it.each(['file', 'all'] as const)(
    'without a map (invalidate %s): the file itself',
    async (how) => {
      const before = await load();
      expect(place(before.first())).toBe('/app/first.ts:2:1');
      const after = await reload(build('changed'), how);
      expect(place(after.changed())).toEqual(own());
      expect(sources()).toBe('none');
    },
  );

  it.each([
    ['read', true],
    ['not read yet', false],
  ])('the map before was %s', async (_, read) => {
    const before = await load();
    if (read) place(before.first());
    const made = before.first(); // its stack is written at the first read
    const after = await reload(build('changed'));
    expect([place(after.changed()), place(made), sources()]).toEqual([own(), own(), 'none']);
  });

  it.each([
    ['another map', inline('next.ts'), '/app/next.ts:2:1', ['file:///app/next.ts']],
    ['a map not found', '//# sourceMappingURL=gone.js.map', own(), 'none'],
    [
      'a map that is no JSON',
      `//# sourceMappingURL=data:application/json;base64,${btoa('{')}`,
      own(),
      'none',
    ],
  ])('with %s: that one', async (_, comment, at, found) => {
    place((await load()).first());
    const after = await reload(build('changed', comment));
    expect([place(after.changed()), sources()]).toEqual([at, found]);
  });

  it('a first map', async () => {
    await reload(build('plain'));
    place((await load()).plain());
    const after = await reload(build('changed', inline('next.ts')));
    expect([place(after.changed()), sources()]).toEqual([
      '/app/next.ts:2:1',
      ['file:///app/next.ts'],
    ]);
  });

  it('twice: the last one', async () => {
    place((await load()).first());
    place((await reload(build('second'))).second());
    const third = await reload(build('third', inline('third.ts')));
    expect([place(third.third()), sources()]).toEqual([
      '/app/third.ts:2:1',
      ['file:///app/third.ts'],
    ]);
    await reload(build('fourth', inline('fourth.ts')));
    const fifth = await reload(build('fifth'));
    expect([place(fifth.fifth()), sources()]).toEqual([own(), 'none']);
  });

  it('with maps off at the second: none, also once they are on again', async () => {
    place((await load()).first());
    maps.setSourceMapsSupport(false);
    const after = await reload(build('changed', inline('next.ts')));
    maps.setSourceMapsSupport(true);
    expect([place(after.changed()), sources()]).toEqual([own(), 'none']);
  });

  // The price: one URL, two texts. A stack has only the URL, so the old code has the last map too.
  it('the code of the build before is placed by the last map', async () => {
    const before = await load();
    place(before.first());
    await reload(build('changed'));
    expect(place(before.first())).toEqual(own());
    await reload(build('again', inline('next.ts')));
    expect(place(before.first())).toBe('/app/next.ts:2:1');
  });

  it('invalidated, not loaded again: the map stays with the code that is there', async () => {
    const before = await load();
    place(before.first());
    vfs.writeFileSync(FILE, new TextEncoder().encode(build('changed')));
    loader.invalidate();
    expect([place(before.first()), sources()]).toEqual([
      '/app/first.ts:2:1',
      ['file:///app/first.ts'],
    ]);
  });

  it.each([
    ['does not compile', 'export function (', 'SYNTAX_ERROR'],
    [
      'names a map Node’s reader throws on',
      build('changed', '//# sourceMappingURL=data:application/json;base64'),
      'ERR_INVALID_ARG_TYPE',
    ],
  ])('that %s: the map before stays', async (_, text, failure) => {
    const before = await load();
    place(before.first());
    const error = await reload(text).catch((caught: Error & { code?: string }) => caught);
    expect([(error as Error).name, (error as { code?: string }).code]).toContain(failure);
    expect([place(before.first()), sources()]).toEqual([
      '/app/first.ts:2:1',
      ['file:///app/first.ts'],
    ]);
  });

  it('after the map is dropped every reader agrees; other maps are as they were', async () => {
    const other = '/app/kept.mjs';
    vfs.writeFileSync(other, new TextEncoder().encode(build('kept', inline('kept.ts'))));
    const kept = (await loader.import(other, '/app/entry.mjs')) as Built;
    place(kept.kept());
    place((await load()).first());
    const cached = () => maps.sourceMapCache() as Record<string, unknown> | undefined;
    const keptRecord = JSON.stringify(cached()?.['file:///app/kept.mjs']);
    expect(Object.keys(cached() ?? {})).toEqual(['file:///app/kept.mjs', 'file:///app/app.mjs']);
    const after = await reload(build('changed'));
    const hooked = () => {
      Error.prepareStackTrace = (_e, [site]) => `${site?.getFileName()}:${site?.getLineNumber()}`;
      try {
        return after.changed().stack;
      } finally {
        Error.prepareStackTrace = realmHook;
      }
    };
    expect([place(after.changed()), sources(), hooked()]).toEqual([
      own(),
      'none',
      `file://${FILE}:2`,
    ]);
    expect(Object.keys(cached() ?? {})).toEqual(['file:///app/kept.mjs']);
    expect(JSON.stringify(cached()?.['file:///app/kept.mjs'])).toBe(keptRecord);
    expect(maps.isMappedSource('/app/first.ts')).toBe(false);
    expect(place(kept.kept())).toBe('/app/kept.ts:2:1');
  });
});
