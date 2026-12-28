/** An agent's free sockets, `_http_agent.js:150`–`:200`, `:310`–`:331`: the program's own alone (ADR-0600 §4). */
import type { HttpParserFile } from '@riftydev/io';

interface PooledSocket {
  readonly destroyed: boolean;
  _httpMessage: unknown;
  destroy(): void;
  once(event: string, listener: () => void): void;
}
interface Agent {
  readonly totalSocketCount: number;
  readonly maxTotalSockets: number;
  readonly maxSockets: number;
  readonly maxFreeSockets: number;
  readonly scheduling: string;
  readonly sockets: Record<string, object[] | undefined>;
  readonly freeSockets: Record<string, PooledSocket[] | undefined>;
  keepSocketAlive(socket: object): boolean;
  removeSocket(socket: object, options: object): void;
}

export const keep: HttpParserFile['keep'] = (owner, given, name, options, onError) => {
  const agent = owner as Agent;
  const socket = given as PooledSocket;
  const free = agent.freeSockets[name] ?? [];
  if (
    agent.totalSocketCount > agent.maxTotalSockets ||
    free.length + (agent.sockets[name]?.length ?? 0) > agent.maxSockets ||
    free.length >= agent.maxFreeSockets ||
    !agent.keepSocketAlive(socket)
  ) {
    socket.destroy();
    return;
  }
  agent.freeSockets[name] = free;
  socket._httpMessage = null;
  agent.removeSocket(socket, options);
  socket.once('error', onError);
  free.push(socket);
};

export const take: HttpParserFile['take'] = (owner, name) => {
  const { freeSockets, scheduling } = owner as Agent;
  const free = freeSockets[name] ?? [];
  while (free[0]?.destroyed) free.shift();
  const socket = scheduling === 'fifo' ? free.shift() : free.pop();
  if (free.length === 0) delete freeSockets[name];
  return socket;
};
