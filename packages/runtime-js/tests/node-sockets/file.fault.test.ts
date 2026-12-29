/**
 * `node-sockets.js` as a file (ADR-0640): what a missing or broken one says at `net.BlockList`, and
 * that the next read asks again.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DIRECTORY_GLOBAL = '__RIFTY_ASSETS_URL';
const FILE = readFileSync(
  fileURLToPath(
    new URL('../../src/builtins/node-sockets/generated/node-sockets.js', import.meta.url),
  ),
);
const root = mkdtempSync(join(tmpdir(), 'node-sockets-file-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let classes: () => typeof import('node:net');
let directory: string;
const put = (bytes: Uint8Array) => writeFileSync(join(directory, 'node-sockets.js'), bytes);
beforeEach(async () => {
  vi.resetModules(); // a program's realm: nothing read yet
  directory = mkdtempSync(join(root, 'at-'));
  (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL] = directory;
  const { nodeSockets } = await import('../../src/builtins/node-sockets/index.ts');
  classes = nodeSockets as unknown as typeof classes;
});
afterEach(() => {
  delete (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL];
});

const failure = (reason: string) =>
  `rifty: node:dgram / net.BlockList / net.SocketAddress / dns.lookupService / dns.resolve / dns.reverse / dns.Resolver could not load node-sockets.js (${directory}/node-sockets.js): ${reason}`;

describe('node-sockets.js', () => {
  it('is read once', () => {
    expect(classes).toThrow(failure('ENOENT'));
    put(FILE);
    const { BlockList } = classes();
    rmSync(join(directory, 'node-sockets.js'));
    expect(classes().BlockList).toBe(BlockList);
  });

  it('a message holding a list or an address is refused: Node clones both, the host would make `{}`', async () => {
    put(FILE);
    const { assertCloneable } = await import('../../src/internal/clone-marks.ts');
    const { BlockList, SocketAddress } = classes();
    for (const value of [new BlockList(), new SocketAddress()])
      expect(() => assertCloneable({ value })).toThrow(
        expect.objectContaining({ name: 'DataCloneError' }),
      );
  });

  it.each([
    ['an HTML fallback page', Buffer.from('<!doctype html>'), "Unexpected token '<'"],
    ['a cut file', FILE.subarray(0, 7_000), ''],
    ['a file cut before its last brace', FILE.subarray(0, FILE.lastIndexOf('}')), ''],
    ['an empty file', Buffer.alloc(0), 'not the file'],
  ])('%s: says which file and what to do', (_name, bytes, reason) => {
    put(bytes);
    expect(classes).toThrow(failure(reason));
    expect(classes).toThrow('Serve @riftydev/runtime-js/node-sockets.js there, or set');
    put(FILE);
    const list = new (classes().BlockList)();
    list.addSubnet('10.0.0.0', 8);
    expect(list.check('10.1.2.3')).toBe(true);
  });
});
