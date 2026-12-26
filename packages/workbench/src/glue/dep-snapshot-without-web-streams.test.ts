// A gzip snapshot in a realm without web streams (ADR-0621 amendment 2026-12-26): its globals are
// the absence's stand-ins; the snapshot's decompression reads the host's classes, taken first (the
// order `installFetchGlobals` keeps: runtime-js `web-streams-absent-host-io.test.ts`). Only the
// network is faked: the host's fetch answers the raw `.gz`. Its own file: this realm keeps them.
import { gzipSync } from 'node:zlib';
import { captureHostStreams, registerBuiltins, webStreams, webStreamsAbsent } from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { buildDepSnapshot, fetchDepSnapshot } from './dep-snapshot.ts';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

it('fetchDepSnapshot decompresses a gzip snapshot past the web streams stand-ins', async () => {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/app/node_modules/a', { recursive: true });
  fs.writeFileSync('/app/package.json', new TextEncoder().encode('{"dependencies":{"a":"1"}}'));
  fs.writeFileSync('/app/node_modules/a/package.json', new TextEncoder().encode('{"name":"a"}'));
  const snapshot = buildDepSnapshot(fs, '/app', { templateId: 't', deps: { a: '1' }, packages: 1 });
  const gz = new Uint8Array(gzipSync(JSON.stringify(snapshot)));
  // Made before the stand-ins: Node's `Response` builds its body from the global (a browser's does not).
  const response = new Response(gz);
  globalThis.fetch = async () => response;

  registerBuiltins([webStreamsAbsent]);
  captureHostStreams();
  webStreams?.install();
  expect(() => new DecompressionStream('gzip')).toThrow("add the 'web-streams' capability");

  expect((await fetchDepSnapshot('/x.json.gz')).packages).toBe(1);
});
