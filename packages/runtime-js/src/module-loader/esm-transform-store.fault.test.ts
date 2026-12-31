/**
 * The store's key for a module read from a file (ADR-0631): the key of its source, whether the
 * client had the file's bytes for it or encoded the source. Node's own SHA-512 and UTF-8 are the
 * oracle. `encoded`: how many times a source was encoded.
 */
import { createHash } from 'node:crypto';
import type { FsSync } from '@riftydev/vfs';
import { MemoryFsSync, copyOnReadFs } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../builtins/index.ts';
import { kept } from '../internal/collected.test-helper.ts';
import { ESM_STORE_MIN_SOURCE, createEsmTransformStoreClient } from './esm-transform-store.ts';
import type { ModuleLoaderOptions } from './loader-types.ts';
import { createModuleLoader } from './loader.ts';

const utf8 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text));
const bytes = (...parts: (string | readonly number[])[]): Uint8Array =>
  new Uint8Array(Buffer.concat(parts.map((part) => Buffer.from(part as string))));
/** A module over the store's floor; `pad` is one character. */
const big = (value: string, pad = 'x'): string =>
  `export const pad = '${pad.repeat(ESM_STORE_MIN_SOURCE)}';\nexport const v = '${value}';\n`;
const keyOf = (source: string): string =>
  `1\n${source.length}\n${createHash('sha512').update(source, 'utf8').digest('hex')}\ncode`;

let encoded = 0;
beforeEach(() => {
  encoded = 0;
  const { encode } = TextEncoder.prototype;
  vi.spyOn(TextEncoder.prototype, 'encode').mockImplementation(function (
    this: TextEncoder,
    text?: string,
  ) {
    if ((text?.length ?? 0) >= ESM_STORE_MIN_SOURCE) encoded++;
    return encode.call(this, text);
  });
});
afterEach(() => void vi.restoreAllMocks());

function client(admits: (id: string) => boolean = () => true) {
  const keys: string[] = [];
  const store = createEsmTransformStoreClient({
    call: (_, payload) => {
      keys.push((payload as { key: string }).key);
      return new Uint8Array(0);
    },
    callBinary: () => null,
    admits,
    codeId: 'code',
  });
  return { keys, store };
}

function program(
  files: Readonly<Record<string, Uint8Array | string>>,
  {
    wrap = (fs: FsSync) => fs,
    admits = undefined as ((id: string) => boolean) | undefined,
    options = {} as ModuleLoaderOptions,
  } = {},
) {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/work', { recursive: true });
  for (const [name, data] of Object.entries(files))
    fs.writeFileSync(`/work/${name}`, typeof data === 'string' ? utf8(data) : data);
  const { keys, store } = client(admits);
  // The files the store was told the bytes of.
  const told: string[] = [];
  const esmTransformStore = {
    ...store,
    decoded(...[id, source, data]: Parameters<typeof store.decoded>) {
      told.push(id);
      store.decoded(id, source, data);
    },
  };
  const loader = createModuleLoader(wrap(fs), { ...options, cwd: '/work', esmTransformStore });
  return {
    fs,
    keys,
    told,
    loader,
    load: (name: string) => loader.import(`/work/${name}`, '/work/e.mjs'),
  };
}

describe('one file: the key of its source', () => {
  const text = big('v');
  const rows: Record<string, [file: Uint8Array, source: string, encodes: number]> = {
    ASCII: [utf8(text), text, 0],
    'characters of two, three and four bytes': [utf8(big('é漢😀', 'é')), big('é漢😀', 'é'), 0],
    'CRLF, CR, U+2028 and U+2029': [
      utf8(`//\r\n//\r//\u2028//\u2029${text}`),
      `//\r\n//\r//\u2028//\u2029${text}`,
      0,
    ],
    'no last line end': [utf8(text.trimEnd()), text.trimEnd(), 0],
    // The source is not all of the file.
    'a BOM': [bytes([0xef, 0xbb, 0xbf], text), text, 1],
    'a hashbang, read as a comment of its length': [
      utf8(`#!/usr/bin/env node\n${text}`),
      `///usr/bin/env node\n${text}`,
      1,
    ],
    'a BOM and a hashbang': [bytes([0xef, 0xbb, 0xbf], `#!node\n${text}`), `//node\n${text}`, 1],
    // The source is all of the file and need not encode to it.
    'U+FFFD of its own': [utf8(big('\ufffd')), big('\ufffd'), 1],
    'a byte that starts nothing': [bytes('//', [0x80], `\n${text}`), `//\ufffd\n${text}`, 1],
    'an overlong form': [bytes('//', [0xc0, 0x80], `\n${text}`), `//\ufffd\ufffd\n${text}`, 1],
    'a surrogate’s bytes': [
      bytes('//', [0xed, 0xa0, 0x80], `\n${text}`),
      `//\ufffd\ufffd\ufffd\n${text}`,
      1,
    ],
    'a character cut by the end': [bytes(`${text}//`, [0xe2, 0x82]), `${text}//\ufffd`, 1],
  };
  for (const [name, [file, source, encodes]] of Object.entries(rows))
    it(name, async () => {
      expect(new TextDecoder().decode(file).replace(/^#!/, '//')).toBe(source);
      const { keys, load } = program({ 'm.mjs': file });
      expect((await load('m.mjs')).v).toBe(/v = '(.*)'/.exec(source)?.[1]);
      expect(keys).toEqual([keyOf(source)]);
      expect(encoded).toBe(encodes);
    });

  it('a file with a hashbang is as long as its source, and its bytes make no key', async () => {
    const file = utf8(`#!node\n${text}`);
    const source = `//node\n${text}`;
    expect(file.length).toBe(utf8(source).length);
    const { keys, load } = program({ 'm.mjs': file });
    await load('m.mjs');
    expect(encoded).toBe(1);
    expect(keys).toEqual([keyOf(source)]);
    expect(keys[0]).not.toContain(createHash('sha512').update(file).digest('hex'));
  });

  it('asks from the floor of source units, whatever the bytes', async () => {
    const at = (units: number) => `//${'é'.repeat(units - 2)}`;
    const { keys, load } = program({
      'under.mjs': at(ESM_STORE_MIN_SOURCE - 1),
      'at.mjs': at(ESM_STORE_MIN_SOURCE),
      'empty.mjs': '',
    });
    for (const name of ['under.mjs', 'at.mjs', 'empty.mjs']) await load(name);
    expect(keys).toEqual([keyOf(at(ESM_STORE_MIN_SOURCE))]);
    expect(encoded).toBe(0);
  });

  it('TypeScript is keyed by the JavaScript it becomes', async () => {
    const { keys, load } = program({ 'm.mts': `const n: number = 1;\n${big('ts')}` });
    expect((await load('m.mts')).v).toBe('ts');
    expect(keys).toEqual([keyOf(`const n         = 1;\n${big('ts')}`)]);
    expect(encoded).toBe(1);
  });
});

describe('a source that is not the file’s own text: its key, never the bytes’', () => {
  const file = `const a = 1;\n/*${'x'.repeat(ESM_STORE_MIN_SOURCE)}*/\nexport { a as x };\n`;
  const renamed = (text: string) => text.replace('a as x', 'a as y');
  const BOM = [0xef, 0xbb, 0xbf];
  const writable = { configurable: true, enumerable: true, writable: true };
  /** A twin's text in place of the file's (`TwinSubstitutionHook.sourceFor`). */
  const twin: ModuleLoaderOptions = {
    twinSubstitution: () => ({
      matches: () => true,
      redirect: () => undefined,
      sourceFor: (path, _, text) => (path === '/work/a.mjs' ? renamed(text) : undefined),
    }),
  };
  const replaced = (method: 'decode' | 'slice') => () => {
    if (method === 'decode') {
      const { decode } = TextDecoder.prototype;
      vi.spyOn(TextDecoder.prototype, 'decode').mockImplementation(function (
        this: TextDecoder,
        ...args
      ) {
        return renamed(decode.apply(this, args));
      });
      return;
    }
    const { slice } = String.prototype;
    vi.spyOn(String.prototype, 'slice').mockImplementation(function (this: string, ...args) {
      return renamed(slice.apply(this, args));
    });
  };
  const rows: Record<
    string,
    { data: Uint8Array; source: string; options?: ModuleLoaderOptions; first?: () => void }
  > = {
    'a BOM': { data: bytes(BOM, file), source: file },
    'a hashbang': { data: utf8(`#!node\n${file}`), source: `//node\n${file}` },
    'a twin’s text of the same length': { data: utf8(file), source: renamed(file), options: twin },
    'the program’s own `decode`': {
      data: utf8(file),
      source: renamed(file),
      first: replaced('decode'),
    },
    'the program’s own `slice`, where a BOM is cut': {
      data: bytes(BOM, file),
      source: renamed(file),
      first: replaced('slice'),
    },
  };
  for (const [name, { data, source, options, first }] of Object.entries(rows))
    it(name, async () => {
      const made = program({ 'package.json': '{"name":"p"}', 'a.mjs': data }, { options });
      first?.();
      const names = Object.keys(await made.load('a.mjs'));
      vi.restoreAllMocks();
      expect(names).toEqual([source === renamed(source) ? 'y' : 'x']);
      expect(made.keys).toEqual([keyOf(source)]);
      expect(made.told).toEqual([]);
    });

  it('a program that left the first byte of a character in the decoder, its `decode` put back', async () => {
    const { decode } = TextDecoder.prototype;
    const { keys, load } = program({ 'a.mjs': bytes([0xa0], file) });
    Object.defineProperty(TextDecoder.prototype, 'decode', {
      configurable: true,
      get(this: TextDecoder) {
        decode.call(this, Uint8Array.of(0xc2), { stream: true });
        Object.defineProperty(TextDecoder.prototype, 'decode', { value: decode, ...writable });
        return decode;
      },
    });
    await load('a.mjs').catch(() => undefined);
    // C2 A0 is a space, and no file's bytes here: A0 alone is no character.
    expect(keys).toEqual([keyOf(`\ufffd${file}`)]);
  });

  it('a `load` hook’s text: the store was told of the file’s own, and does not take it', async () => {
    const hooks = `import { registerHooks } from 'node:module';
registerHooks({ load(url, context, next) {
  const read = next(url, context);
  if (!url.endsWith('/a.mjs')) return read;
  return { ...read, source: String(read.source).replace('a as x', 'a as y') };
} });
export const names = Object.keys(await import('./a.mjs'));
`;
    const { keys, told, load } = program({ 'a.mjs': file, 'hooks.mjs': hooks });
    expect((await load('hooks.mjs')).names).toEqual(['y']);
    expect(told).toContain('/work/a.mjs');
    expect(keys).toEqual([keyOf(renamed(file))]);
    expect(encoded).toBe(1);
  });

  it('the file’s own text: told, once', async () => {
    const { keys, told, load } = program({ 'a.mjs': file });
    expect(Object.keys(await load('a.mjs'))).toEqual(['x']);
    expect({ keys, told, encoded }).toEqual({
      keys: [keyOf(file)],
      told: ['/work/a.mjs'],
      encoded: 0,
    });
  });
});

describe('several files: never the key of another source', () => {
  const [a, b] = [big('a'), big('b')];

  it('two of one length read one after the other: the first is encoded', async () => {
    const entry = "export { v as a } from './a.mjs';\nexport { v as b } from './b.mjs';\n";
    const { keys, load } = program({ 'a.mjs': a, 'b.mjs': b, 'm.mjs': entry });
    expect(await load('m.mjs')).toMatchObject({ a: 'a', b: 'b' });
    expect(keys).toEqual([keyOf(a), keyOf(b)]);
    expect(encoded).toBe(1);
  });

  it('one read between another’s read and its key, in imports side by side', async () => {
    const names = ['a', 'b', 'c', 'd'];
    const files = Object.fromEntries(names.map((name) => [`${name}.mjs`, big(name)]));
    const { keys, load } = program(files);
    const loaded = await Promise.all(names.map((name) => load(`${name}.mjs`)));
    expect(loaded.map((m) => m.v)).toEqual(names);
    expect([...keys].sort()).toEqual(names.map((name) => keyOf(big(name))).sort());
  });

  it('one content at two paths has one key', async () => {
    const entry = "export { v as a } from './a.mjs';\nexport { v as b } from './b.mjs';\n";
    const { keys, load } = program({ 'a.mjs': a, 'b.mjs': a, 'm.mjs': entry });
    expect(await load('m.mjs')).toMatchObject({ a: 'a', b: 'a' });
    expect(keys).toEqual([keyOf(a), keyOf(a)]);
    expect(encoded).toBe(0);
  });

  it('bytes that decode to another file’s text have its key', async () => {
    const lost = bytes('//', [0x80], `\n${a}`);
    const kept = `//\ufffd\n${a}`;
    const { keys, load } = program({ 'lost.mjs': lost, 'kept.mjs': kept });
    await load('lost.mjs');
    await load('kept.mjs');
    expect(keys).toEqual([keyOf(kept), keyOf(kept)]);
    // Not the key of the bytes: they are no source's.
    expect(keys[0]).not.toContain(createHash('sha512').update(lost).digest('hex'));
  });

  it('a file rewritten in its length: after its load, and between its read and its key', async () => {
    const { fs, keys, loader, load } = program({ 'a.mjs': a });
    expect((await load('a.mjs')).v).toBe('a');
    fs.writeFileSync('/work/a.mjs', utf8(b));
    loader.invalidate('/work/a.mjs');
    expect((await load('a.mjs')).v).toBe('b');
    expect(keys).toEqual([keyOf(a), keyOf(b)]);

    // The entry's second import is read after the first: that read rewrites the first in place.
    encoded = 0;
    const late = program(
      { 'a.mjs': a, 'b.mjs': '', 'm.mjs': "export { v } from './a.mjs';\nimport './b.mjs';\n" },
      {
        wrap: (store) =>
          new Proxy(store, {
            get(target, name) {
              const own = Reflect.get(target, name, target);
              if (typeof own !== 'function') return own;
              return (...args: unknown[]) => {
                if (name === 'readFileBytesSync' && args[0] === '/work/b.mjs')
                  target.writeFileRangeSync('/work/a.mjs', utf8(b), 0);
                return Reflect.apply(own, target, args);
              };
            },
          }),
      },
    );
    expect((await late.load('m.mjs')).v).toBe('a');
    expect(Buffer.from(late.fs.readFileBytesSync('/work/a.mjs')).toString()).toBe(b);
    expect(late.keys).toEqual([keyOf(a)]);
    expect(encoded).toBe(0);
  });

  it('a path that may not ask has no key, and lends its bytes to none', async () => {
    const admits = (id: string) => !id.includes('twin');
    const { keys, load } = program({ 'twin.mjs': a, 'a.mjs': a }, { admits });
    await load('twin.mjs');
    expect(keys).toEqual([]);
    await load('a.mjs');
    expect(keys).toEqual([keyOf(a)]);
  });
});

/** A guest's file system, as its owner's reads are: each a copy of its own; the large ones watched. */
function watched() {
  const reads: WeakRef<Uint8Array>[] = [];
  const wrap = (fs: FsSync): FsSync => {
    const copies = copyOnReadFs(fs);
    return {
      ...copies,
      readFileBytesSync(path) {
        const data = copies.readFileBytesSync(path);
        if (data.length >= ESM_STORE_MIN_SOURCE) reads.push(new WeakRef(data));
        return data;
      },
    };
  };
  return { reads, wrap };
}

describe('the client’s bytes of a file', () => {
  const id = '/work/m.mjs';

  it('serve the very source they were read with, by content', () => {
    const [a, b] = [big('a'), big('b')];
    const { keys, store } = client();
    store.decoded(id, a, utf8(a));
    store.get(id, b, true);
    expect(encoded).toBe(1);
    // Another string of the same text.
    store.get(id, Buffer.from(a).toString(), true);
    expect(encoded).toBe(1);
    expect(keys).toEqual([keyOf(b), keyOf(a)]);
  });

  it('are gone once its module is loaded, and when a loaded module is read again', async () => {
    const { reads, wrap } = watched();
    const files = {
      'm.mjs': big('m'),
      'same.mjs': big('m'),
      't.mts': `const n: number = 1;\n${big('t')}`,
      'twin.mjs': big('w'),
    };
    const admits = (id: string) => !id.includes('twin');
    for (const names of [
      ['m.mjs'],
      ['m.mjs', 'm.mjs'],
      ['m.mjs', 'same.mjs'],
      ['t.mts'],
      ['twin.mjs', 'twin.mjs'],
    ]) {
      const { load } = program(files, { wrap, admits });
      for (const name of names) await load(name);
      expect(reads.length, names.join()).toBe(names.length);
      expect(await kept(reads.splice(0)), names.join()).toBe(0);
    }
  });

  it('are not kept of a CommonJS module', async () => {
    const { reads, wrap } = watched();
    const text = `exports.v = 'c';\nexports.pad = '${'x'.repeat(ESM_STORE_MIN_SOURCE)}';\n`;
    const { load } = program({ 'c.cjs': text }, { wrap });
    expect((await load('c.cjs')).v).toBe('c');
    expect(reads.length).toBeGreaterThan(0);
    expect(await kept(reads)).toBe(0);
  });

  it('are let go when the transport fails, and none is kept after', async () => {
    for (const call of [
      () => {
        throw new Error('no transport');
      },
      () => null,
    ]) {
      const store = createEsmTransformStoreClient({ call, callBinary: call, admits: () => true });
      const reads: WeakRef<Uint8Array>[] = [];
      const read = (name: string) => {
        const data = utf8(big(name));
        reads.push(new WeakRef(data));
        store.decoded(`/work/${name}.mjs`, big(name), data);
      };
      read('a');
      expect(store.get('/work/b.mjs', big('b'), true)).toBeUndefined();
      expect(await kept(reads)).toBe(0);
      read('c');
      expect(await kept(reads)).toBe(0);
    }
  });

  it('of another file are let go when a put fails', async () => {
    const reads: WeakRef<Uint8Array>[] = [];
    const store = createEsmTransformStoreClient({
      call: () => {
        // Read while the first file is loaded, never asked for.
        const data = utf8(big('b'));
        reads.push(new WeakRef(data));
        store.decoded('/work/b.mjs', big('b'), data);
        return new Uint8Array(0);
      },
      callBinary: () => {
        throw new Error('no transport');
      },
      admits: () => true,
    });
    const fs = new MemoryFsSync();
    fs.mkdirSync('/work', { recursive: true });
    fs.writeFileSync('/work/a.mjs', utf8(big('a')));
    const loader = createModuleLoader(fs, { cwd: '/work', esmTransformStore: store });
    expect((await loader.import('/work/a.mjs', '/work/e.mjs')).v).toBe('a');
    expect(reads.length).toBe(1);
    expect(await kept(reads)).toBe(0);
  });
});
