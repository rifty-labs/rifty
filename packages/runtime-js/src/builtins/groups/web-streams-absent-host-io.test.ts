// Rifty's own I/O in a realm without web streams (ADR-0621 amendment 2026-12-26): the host's
// classes are taken before the stand-ins replace the globals, so a snapshot's gzip still decodes,
// and the transfer guard installs over the stand-ins; a VFS's `openReadable` makes the realm's
// global, so there it refuses by name. Its own file: this realm keeps the stand-ins.
import { gzipSync } from 'node:zlib';
import { MemoryVfs } from '@riftydev/vfs';
import { expect, it, vi } from 'vitest';

it("without web streams: the host's classes decode gzip, the transfer guard installs, openReadable refuses by name", async () => {
  // The browser realm's branch of `installFetchGlobals`.
  vi.stubGlobal('WorkerGlobalScope', class {});
  const io = await import('@riftydev/io');
  const { installFetchGlobals } = await import('../fetch-globals.ts');
  io.registerBuiltins([io.webStreamsAbsent]);
  installFetchGlobals(io.fetchAbsent);
  expect(() => new ReadableStream()).toThrow("add the 'web-streams' capability");
  expect(() => new Blob(['x']).stream()).toThrow("add the 'web-streams' capability");

  const reader = io.decompressHost(gzipSync('rifty snapshot'), 'gzip').getReader();
  const chunks: Uint8Array[] = [];
  for (let next = await reader.read(); !next.done; next = await reader.read())
    chunks.push(next.value);
  expect(Buffer.concat(chunks).toString()).toBe('rifty snapshot');

  expect(() => io.installTransferGuard()).not.toThrow();

  const vfs = new MemoryVfs();
  await vfs.writeFile('/f.bin', new Uint8Array([1, 2, 3]));
  await expect(vfs.openReadable('/f.bin')).rejects.toMatchObject({
    name: 'NotImplementedError',
    feature: 'stream/web.ReadableStream',
    message:
      "Not implemented: stream/web.ReadableStream (node:stream/web is not in this sandbox: add the 'web-streams' capability)",
  });
});
