/** `fs-cp.js` and `v8-serdes.js` as files (ADR-0640): what reads each, what a missing or broken one says in every form of the API, and that the next call reads again. */
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import nativeV8 from 'node:v8';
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
const broken = (text: string) =>
  [
    ['an HTML fallback page', '<!doctype html>', 'Unexpected token'],
    ['a cut file', 'var engine=(()=>{', ''],
    ['another script', '1;', 'not the file'],
    [
      'the file cut in its last statement',
      text.slice(0, text.lastIndexOf('module.exports') + 16),
      'Unexpected end of input',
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

  it.each(broken(readFileSync(FILE, 'utf8')))('%s fails by name', async (_name, text, reason) => {
    const fs = fsOf();
    writeFileSync(join(directory, 'fs-cp.js'), text);
    const said = await messages(fs);
    expect(said.length).toBe(3);
    for (const message of said) expect(message).toContain(failure('fs.cp()', 'fs-cp.js', reason));
    expect(fs.existsSync('/to')).toBe(false);
    copyFileSync(FILE, join(directory, 'fs-cp.js'));
    fs.cpSync('/from', '/to', { recursive: true });
    expect(fs.readFileSync('/to/a.txt', 'utf8')).toBe('a');
  });
});

describe('v8-serdes.js', () => {
  const FILE = at('v8-serdes/generated/v8-serdes.js');
  const v8Of = () => load('v8') as typeof nativeV8;
  const value = { list: [1, 'two', new Map([[3n, new Date(0)]])] };
  const calls = (v8: typeof nativeV8) => [
    () => v8.serialize(value),
    () => v8.deserialize(nativeV8.serialize(value)),
    () => new v8.Serializer(),
    () => new v8.Deserializer(nativeV8.serialize(value)),
  ];

  it('is read by the first serializer made, not by require, the classes or a subclass', () => {
    const v8 = v8Of();
    class Mine extends v8.DefaultSerializer {}
    expect(Object.keys(v8.Serializer.prototype)).toEqual(
      Object.keys(nativeV8.Serializer.prototype),
    );
    expect(Mine.prototype instanceof v8.Serializer).toBe(true);
    for (const call of calls(v8))
      expect(call).toThrow(failure('node:v8', 'v8-serdes.js', 'ENOENT'));
    copyFileSync(FILE, join(directory, 'v8-serdes.js'));
    expect(v8.serialize(value).equals(nativeV8.serialize(value))).toBe(true);
    rmSync(join(directory, 'v8-serdes.js')); // not asked for again
    expect(v8.deserialize(nativeV8.serialize(value))).toEqual(value);
    const mine = new Mine();
    mine.writeHeader();
    mine.writeValue(value);
    expect(mine.releaseBuffer().equals(nativeV8.serialize(value))).toBe(true);
  });

  it.each(broken(readFileSync(FILE, 'utf8')))('%s fails by name', (_name, text, reason) => {
    const v8 = v8Of();
    writeFileSync(join(directory, 'v8-serdes.js'), text);
    for (const call of calls(v8)) expect(call).toThrow(failure('node:v8', 'v8-serdes.js', reason));
    copyFileSync(FILE, join(directory, 'v8-serdes.js'));
    expect(v8.deserialize(v8.serialize(value))).toEqual(value);
  });
});
