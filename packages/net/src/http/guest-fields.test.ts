/** The program owns the namespace of these objects: a string name of ours Node lacks can collide. */
import nodeHttp from 'node:http';
import nodeNet from 'node:net';
import { expect, it } from 'vitest';
import http from '../http.ts';
import * as net from '../net.ts';
import { WebSocketUpgradeSocket } from './upgrade-socket.ts';

type Named = Record<'req' | 'res' | 'socket' | 'server' | 'netServer', object>;

function names(target: object): string[] {
  const found = new Set<string>();
  for (let o = target; o && o !== Object.prototype; o = Object.getPrototypeOf(o))
    for (const key of Reflect.ownKeys(o)) if (typeof key === 'string') found.add(key);
  return [...found];
}

/** The same exchange on both sides, looked at from its handler. */
function exchange(api: typeof nodeHttp, netServer: object): Promise<Named> {
  return new Promise((resolve, reject) => {
    const server = api.createServer((req, res) => {
      req.socket.setTimeout(1000);
      resolve({ req, res, socket: req.socket, server, netServer });
      res.end();
      server.close();
    });
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      api.get({ host: '127.0.0.1', port, agent: false }, (res) => res.resume()).on('error', reject);
    });
  });
}

it('adds no string-named state beside Node’s own names', async () => {
  const node = await exchange(nodeHttp, nodeNet.createServer());
  const rifty = await exchange(http as unknown as typeof nodeHttp, net.createServer());
  for (const key of Object.keys(node) as (keyof Named)[]) {
    const known = new Set(names(node[key]));
    expect(
      names(rifty[key]).filter((name) => !known.has(name)),
      key,
    ).toEqual([]);
  }
  const socket = new WebSocketUpgradeSocket({
    cid: 'c',
    url: 'ws://localhost/',
    protocols: [],
    sendBridgeFrame: () => {},
  });
  const known = new Set(names(node.socket));
  // `encrypted` is a TLS socket's; the rest is the bridge's side of the socket.
  expect(names(socket).filter((name) => !known.has(name) && !name.startsWith('_'))).toEqual([
    'encrypted',
  ]);
});
