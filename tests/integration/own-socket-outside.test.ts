/**
 * A request over the program's own `net.connect` to a host outside, whose bytes the page's fetch carries.
 * What fetch cannot do of the socket Node does (`http.get` ends with 200): here the request says so, and
 * nothing falls out of a callback of the socket. `fetch` is the network, faked.
 */
import '@riftydev/net/register-builtins';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

const PROGRAM = `
  const http = require('node:http');
  const net = require('node:net');
  exports.ask = (later, when, method, ...args) => new Promise((resolve) => {
    const log = [];
    const open = () => net.connect(80, 'far.test');
    const createConnection = later ? (_, done) => void setTimeout(() => done(null, open()), 5) : open;
    const req = http.get({ host: 'far.test', createConnection }, (res) => {
      res.resume().on('end', () => log.push('end ' + res.statusCode));
    });
    req.on('error', (error) => log.push('error ' + error.feature)).on('close', () => resolve(log));
    const call = () => {
      try { req[method](...args); } catch (error) { log.push('threw ' + error.feature); }
    };
    if (when === 'before') call(); else req.on('socket', call);
  });
`;
type Ask = (later: boolean, when: string, method: string, ...args: unknown[]) => Promise<string[]>;

it.each([false, true])('socket options of fetch, a socket given later: %s', async (later) => {
  const network = vi.fn(async () => new Response('x'));
  vi.stubGlobal('fetch', network);
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/work/package.json': '{}', '/work/main.js': PROGRAM });
  const { ask } = createModuleLoader(vfs, { cwd: '/work' }).require('./main.js', '/work/x.js') as {
    ask: Ask;
  };
  for (const method of ['setNoDelay', 'setSocketKeepAlive']) {
    const refused = `http.ClientRequest.${method}`;
    expect(await ask(later, 'before', method, true)).toEqual(['end 200']);
    expect(await ask(later, 'socket', method, true)).toEqual(['end 200']);
    network.mockClear();
    // The socket is there at once, or not yet.
    expect(await ask(later, 'before', method, false)).toEqual(
      later ? [`error ${refused}`] : [`threw ${refused}`, 'end 200'],
    );
    expect(network).toHaveBeenCalledTimes(later ? 0 : 1);
    expect(await ask(later, 'socket', method, false)).toEqual([`threw ${refused}`, 'end 200']);
  }
});
