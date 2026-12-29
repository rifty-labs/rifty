/** `node-websocket.js` as a file (ADR-0640): what a missing or broken one says at `new WebSocket('ws://localhost')`, and that the next one reads again. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer } from '../../packages/net/src/http/server.ts';

const FILE = readFileSync(
  fileURLToPath(
    new URL(
      '../../packages/runtime-js/src/builtins/fetch/generated/node-websocket.js',
      import.meta.url,
    ),
  ),
);
const directory = mkdtempSync(join(tmpdir(), 'node-websocket-'));
const realm = globalThis as Record<string, unknown>;
const open = (): WebSocket => new WebSocket('ws://localhost:2');

beforeAll(async () => {
  realm.__RIFTY_ASSETS_URL = directory;
  const io = await import('../../packages/io/src/index.ts');
  const { netBuiltins } = await import('../../packages/net/src/builtins.ts');
  const { webStreamsBuiltins } = await import(
    '../../packages/runtime-js/src/builtins/groups/web-streams.ts'
  );
  const { nodeFetch } = await import('../../packages/runtime-js/src/builtins/fetch/install.ts');
  const { installHostAsyncKeepalive } = await import(
    '../../packages/runtime-js/src/builtins/host-async-keepalive.ts'
  );
  io.registerBuiltins([webStreamsBuiltins, netBuiltins]);
  nodeFetch(realm as never, fetch);
  installHostAsyncKeepalive();
});
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
  realm.__RIFTY_ASSETS_URL = undefined;
});

const failure = (reason: string) =>
  `rifty: WebSocket could not load node-websocket.js (${directory}/node-websocket.js): ${reason}`;

describe('node-websocket.js', () => {
  it.each([
    ['no file', undefined, 'ENOENT'],
    ['an HTML fallback page', Buffer.from('<!doctype html>'), "Unexpected token '<'"],
    ['a cut file', FILE.subarray(0, 7_000), ''],
    ['an empty file', Buffer.alloc(0), 'not the file'],
  ])('%s: says which file and what to do', (_name, bytes, reason) => {
    if (bytes) writeFileSync(join(directory, 'node-websocket.js'), bytes);
    expect(open).toThrow(failure(reason));
    expect(open).toThrow('Serve @riftydev/runtime-js/node-websocket.js there, or set');
  });

  it('is read again after a failure, then never', async () => {
    writeFileSync(join(directory, 'node-websocket.js'), FILE);
    const socket = open();
    rmSync(join(directory, 'node-websocket.js'));
    expect(socket).toBeInstanceOf(WebSocket);
    expect(open().url).toBe('ws://localhost:2/');
    const { code } = await new Promise<CloseEvent>((done) => {
      socket.onclose = done;
    });
    expect(code).toBe(1006);
  });

  it('gives a server that never answers up after 300 s, as undici', async () => {
    const server = createServer();
    let asked = 0;
    server.on('upgrade', () => asked++);
    await new Promise<void>((done) => server.listen(3417, done));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const events: string[] = [];
      const socket = new WebSocket('ws://localhost:3417');
      socket.onerror = () => events.push('error');
      socket.onclose = ({ code }) => events.push(`close ${code}`);
      await vi.waitFor(() => expect(asked).toBe(1));
      await vi.advanceTimersByTimeAsync(299_000);
      expect(events).toEqual([]);
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.waitFor(() => expect(events).toEqual(['error', 'close 1006']));
    } finally {
      vi.useRealTimers();
      server.close();
    }
  });
});
