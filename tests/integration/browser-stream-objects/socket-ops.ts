import { outcome } from './analysis.ts';

export const socketObjects = [
  'http.ClientRequest',
  'req.socket',
  'clientRes.socket',
  'WebSocketUpgradeSocket',
  'WebSocketClientSocket',
  'net.Server socket',
  'net.Socket',
];

// Exact generated-core differences. Raw TCP writes and server teardown have no
// fetch equivalent (net/http-objects-stream-lifecycle). No socket async iterator.
const gaps: Record<string, string> = {
  'addAbortSignal req.socket':
    'same=true [uncaught NotImplementedError http.IncomingMessage.socket.destroy]',
  'pipeInto req.socket':
    'source ended [uncaught NotImplementedError http.IncomingMessage.socket.destroy]',
  'pipelineInto req.socket':
    'throws uncaught, unsettled [uncaught NotImplementedError http.IncomingMessage.socket.destroy; uncaught NotImplementedError http.socket.end]',
  'pipelineInto clientRes.socket':
    'cb NotImplementedError http.socket.write [uncaught NotImplementedError http.socket.end]',
  'composeIntoEnd req.socket': 'threw NotImplementedError http.IncomingMessage.socket.destroy',
  'composeIntoEnd clientRes.socket':
    'cb null [uncaught NotImplementedError http.socket.end; error NotImplementedError http.socket.write]',
  // net/ws-bridge-close: server end closes both halves before the peer replies.
  'composeIntoEnd WebSocketUpgradeSocket': 'cb null',
};
for (const name of ['req.socket', 'clientRes.socket']) {
  for (const op of ['pairWrite', 'composeWrite'])
    gaps[`${op} ${name}`] = 'threw NotImplementedError http.socket.write';
}
for (const name of socketObjects) {
  if (name === 'http.ClientRequest') continue;
  for (const op of ['composeRead', 'fromRead', 'forAwait'])
    gaps[`${op} ${name}`] = 'threw TypeError';
  gaps[`readableFrom ${name}`] = 'threw ERR_INVALID_ARG_TYPE';
}

export function expectedSocketCore(cell: string, node: string): string {
  return outcome(gaps[cell] ?? node);
}
