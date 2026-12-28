/**
 * `http-parser.wasm` as a file (ADR-0705): a request over the program's own socket and
 * `require('_http_common')` read it; a missing or broken one is named, and the next use reads again.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';

const DIRECTORY_GLOBAL = '__RIFTY_ASSETS_URL';
const FILE = readFileSync(
  fileURLToPath(
    new URL('../../runtime-js/src/node-http-parser/generated/http-parser.wasm', import.meta.url),
  ),
);
const root = mkdtempSync(join(tmpdir(), 'http-parser-file-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let directory: string;
let http: typeof import('node:http');
let load: (name: string) => unknown;
let Duplex: typeof import('node:stream').Duplex;
const put = (bytes: Uint8Array) => writeFileSync(join(directory, 'http-parser.wasm'), bytes);
beforeEach(async () => {
  vi.resetModules(); // a program's realm: nothing read yet
  directory = mkdtempSync(join(root, 'at-'));
  (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL] = directory;
  await import('@riftydev/runtime-js');
  const { loadBuiltin, registerBuiltins } = await import('@riftydev/io');
  registerBuiltins([(await import('@riftydev/net/internal/builtins')).netBuiltins]);
  load = loadBuiltin;
  http = load('http') as typeof http;
  ({ Duplex } = load('stream') as { Duplex: typeof Duplex });
});
afterEach(() => {
  delete (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL];
});

const failure = (reason: string) =>
  `rifty: node:http could not load http-parser.wasm (${directory}/http-parser.wasm): ${reason}`;

/** A request over a socket that answers it; what its caller sees. */
function ask() {
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, done) {
      done();
      if (String(chunk).endsWith('\r\n\r\n'))
        this.push('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi');
    },
  });
  const seen = new Promise<string>((resolve) => {
    http
      .get({ host: 'any.example', createConnection: () => socket as never }, async (res) => {
        let text = '';
        for await (const chunk of res) text += chunk;
        resolve(`${res.statusCode} ${text}`);
      })
      .on('error', (error) => resolve(error.message));
  });
  return { socket, seen };
}

it('a missing file is the error of the request, whose socket closes; the next one reads again', async () => {
  const { socket, seen } = ask();
  expect(await seen).toContain(failure('ENOENT'));
  expect(socket.destroyed).toBe(true);
  put(FILE);
  expect(await ask().seen).toBe('200 hi');
  rmSync(join(directory, 'http-parser.wasm'));
  expect(await ask().seen).toBe('200 hi');
});

it.each([
  ['an HTML fallback page', Buffer.from('<!doctype html>')],
  ['a cut file', FILE.subarray(0, 40_000)],
  ['a module without the library', Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])],
])('%s is named by the request and by _http_common', async (_name, bytes) => {
  put(bytes);
  expect(await ask().seen).toContain(failure(''));
  expect(() => load('_http_common')).toThrow(failure(''));
  put(FILE);
  expect(load('_http_common')).toHaveProperty('HTTPParser');
});

it('is not read by a request without a socket of the program', async () => {
  const error = await new Promise((resolve) =>
    http.get({ host: '127.0.0.1', port: 1 }).on('error', resolve),
  );
  expect(error).toMatchObject({ code: 'ECONNREFUSED' });
});
