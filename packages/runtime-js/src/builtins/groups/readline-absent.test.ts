// A realm whose list has `readlineAbsent` for the readline group (ADR-0616, ADR-0621): `node:readline`
// and `node:readline/promises` import with Node's names, a use throws by name, and base's
// `FileHandle.readLines` (readline's route) refuses naming the capability before its stream opens.
// Order matters: one registry per file, each test lists one more group.
import {
  NotImplementedError,
  listBuiltins,
  loadBuiltin,
  readlineAbsent,
  registerBuiltins,
} from '@riftydev/io';
import { afterEach, describe, expect, it } from 'vitest';
import { resetSyncMirror } from '../fs-sync-mirror.ts';
import { promises, writeFileSync } from '../fs.ts';
import { baseBuiltins } from './base.ts';
import { readlineBuiltins } from './readline.ts';

afterEach(() => resetSyncMirror());

const why = (module: string) =>
  `node:${module} is not in this sandbox: add the 'readline' capability`;
type Handle = Awaited<ReturnType<typeof promises.open>> & { readLines(o?: unknown): unknown };

async function readLinesOf(text: string, use: (handle: Handle) => unknown) {
  writeFileSync('/lines.txt', text);
  const handle = (await promises.open('/lines.txt')) as Handle;
  try {
    return await use(handle);
  } finally {
    await handle.close();
  }
}

describe('readline without its group', () => {
  it('a realm listing neither: no module, readLines refused by name', async () => {
    registerBuiltins([baseBuiltins]);
    expect(loadBuiltin('readline')).toBeNull();
    expect(listBuiltins()).not.toContain('readline');
    await readLinesOf('a\n', (handle) => {
      expect(() => handle.readLines()).toThrow(new NotImplementedError('FileHandle.readLines'));
    });
  });

  it("with its absence: Node's names, a use names the capability, readLines refused before its stream opens", async () => {
    registerBuiltins([readlineAbsent]);
    const readline = loadBuiltin('node:readline') as Record<string, () => unknown>;
    const promisesModule = loadBuiltin('readline/promises') as Record<string, () => unknown>;
    expect(readline).toBe(loadBuiltin('readline'));
    // base's places: `module.builtinModules` order kept.
    const names = listBuiltins();
    expect(names.slice(names.indexOf('http2') + 1, names.indexOf('http2') + 3)).toEqual([
      'readline',
      'readline/promises',
    ]);
    expect(() => readline.createInterface?.()).toThrow(
      `Not implemented: readline.createInterface (${why('readline')})`,
    );
    expect(() => promisesModule.createInterface?.()).toThrow(
      `Not implemented: readline/promises.createInterface (${why('readline/promises')})`,
    );
    expect(() => readline.promises).toThrow(
      `Not implemented: readline.promises (${why('readline')})`,
    );
    await readLinesOf('a\n', async (handle) => {
      let error: unknown;
      try {
        handle.readLines();
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toEqual(
        expect.objectContaining({
          name: 'NotImplementedError',
          feature: 'FileHandle.readLines',
          message: `Not implemented: FileHandle.readLines (${why('readline')})`,
        }),
      );
      // No stream took the handle: it still reads from 0 and stays open.
      expect(String(await handle.readFile('utf8'))).toBe('a\n');
      expect(handle.fd).toBeGreaterThanOrEqual(0);
    });
  });

  it('the group listed after its absence replaces it: modules and readLines as Node', async () => {
    registerBuiltins([readlineBuiltins]);
    const readline = loadBuiltin('readline') as { Interface: new () => unknown };
    expect(typeof readline.Interface).toBe('function');
    const lines = await readLinesOf('alpha\r\nbeta\ngamma', async (handle) => {
      const read: string[] = [];
      const rl = handle.readLines() as AsyncIterable<string>;
      // Node's internal Interface, not the public one.
      expect(rl instanceof readline.Interface).toBe(false);
      for await (const line of rl) read.push(line);
      return read;
    });
    expect(lines).toEqual(['alpha', 'beta', 'gamma']);
  });
});
