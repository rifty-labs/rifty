import { netBuiltins } from '@riftydev/net/internal/builtins';
import riftyProcess from '@riftydev/runtime-js/builtins/process';
import { expect, it } from 'vitest';
import { loadBuiltin, registerBuiltins } from '../../../packages/io/src/index.ts';
import '@riftydev/runtime-js';

registerBuiltins([netBuiltins]);
const http2 = loadBuiltin('http2') as unknown as typeof import('node:http2');

it('a server that speaks HTTP/1.1 alone says once that a stream or a session never comes', async () => {
  const warnings: string[] = [];
  const heard = (warning: Error) => void warnings.push(warning.message);
  riftyProcess.on('warning', heard);
  try {
    const server = http2.createSecureServer({ allowHTTP1: true });
    server.on('request', () => {});
    await new Promise((done) => setTimeout(done, 5));
    expect(warnings).toEqual([]);
    server.on('stream', () => {}).on('stream', () => {});
    server.on('session', () => {});
    await new Promise((done) => setTimeout(done, 5));
    expect(warnings).toEqual([
      "http2: 'stream' never comes, this server speaks HTTP/1.1 alone; answer in 'request'",
    ]);
    expect(server.listenerCount('stream')).toBe(2);
  } finally {
    riftyProcess.off('warning', heard);
  }
});

it('without `allowHTTP1` it refuses by name', () => {
  expect(() => http2.createSecureServer({})).toThrow('Not implemented: http2.createSecureServer');
});
