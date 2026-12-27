/** `fs-cp.js` as a file (ADR-0640): what reads it, what a missing or broken one says in every form of the API, and that the next call reads again. */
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
