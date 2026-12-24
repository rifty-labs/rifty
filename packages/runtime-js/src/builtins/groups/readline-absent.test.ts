// A realm whose list has `readlineAbsent` for the readline group (ADR-0616, ADR-0621): `node:readline`
// and `node:readline/promises` import with Node's names, a use throws by name, and base's
// `FileHandle.readLines` (readline's route) refuses naming the capability; the handle stays usable.
// Each test: a fresh registry (modules reset), base and the lists its title names.
import { describe, expect, it, vi } from 'vitest';

const why = (module: string) =>
  `node:${module} is not in this sandbox: add the 'readline' capability`;
type Handle = {
  readLines(o?: unknown): unknown;
  readFile(e: string): Promise<unknown>;
  fd: number;
};

async function realm() {
  vi.resetModules();
  const io = await import('@riftydev/io');
  const fs = await import('../fs.ts');
  const { baseBuiltins } = await import('./base.ts');
  const { readlineBuiltins } = await import('./readline.ts');
  io.registerBuiltins([baseBuiltins]);
  async function readLinesOf<T>(text: string, use: (handle: Handle) => T | Promise<T>) {
    fs.writeFileSync('/lines.txt', text);
    const handle = (await fs.promises.open('/lines.txt')) as unknown as Handle & {
      close(): Promise<void>;
    };
    try {
      return await use(handle);
    } finally {
      await handle.close();
    }
  }
  return { io, readlineBuiltins, readLinesOf };
}

describe('readline without its group', () => {
  it('a realm listing neither: no module, readLines refused by name', async () => {
    const { io, readLinesOf } = await realm();
    expect(io.loadBuiltin('readline')).toBeNull();
    expect(io.listBuiltins()).not.toContain('readline');
    await readLinesOf('a\n', (handle) => {
      expect(() => handle.readLines()).toThrow(new io.NotImplementedError('FileHandle.readLines'));
    });
  });

  it("with its absence: Node's names, a use names the capability, readLines refused by name", async () => {
    const { io, readLinesOf } = await realm();
    io.registerBuiltins([io.readlineAbsent]);
    const readline = io.loadBuiltin('node:readline') as Record<string, () => unknown>;
    const promisesModule = io.loadBuiltin('readline/promises') as Record<string, () => unknown>;
    expect(readline).toBe(io.loadBuiltin('readline'));
    // base's places: `module.builtinModules` order kept.
    const names = io.listBuiltins();
    expect(names.indexOf('http2')).toBeGreaterThanOrEqual(0);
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
      // The handle stays usable: open, read from 0.
      expect(String(await handle.readFile('utf8'))).toBe('a\n');
      expect(handle.fd).toBeGreaterThanOrEqual(0);
    });
  });

  it('the group listed after its absence replaces it: modules and readLines as Node', async () => {
    const { io, readlineBuiltins, readLinesOf } = await realm();
    io.registerBuiltins([io.readlineAbsent]);
    io.registerBuiltins([readlineBuiltins]);
    const readline = io.loadBuiltin('readline') as {
      Interface: new () => unknown;
      createInterface(o: object): AsyncIterable<string>;
    };
    // The module works: Node's createInterface reads lines.
    const viaModule = await readLinesOf('one\ntwo', async (handle) => {
      const read: string[] = [];
      const input = (handle as unknown as { createReadStream(): object }).createReadStream();
      for await (const line of readline.createInterface({ input })) read.push(line);
      return read;
    });
    expect(viaModule).toEqual(['one', 'two']);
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
