import { WebSocketServer } from 'ws';

/** An echo that tells how each client left. */
export function serve(told) {
  const server = new WebSocketServer({ port: 0 });
  server.on('connection', (socket, request) => {
    told(
      `${request.url} came: ${request.headers['user-agent']}, ${socket.protocol || 'no protocol'}`,
    );
    socket.on('message', (data, binary) => socket.send(data, { binary }));
    socket.on('close', (code, reason) => told(`${request.url} left: ${code} ${reason}`));
  });
  return new Promise((resolve) => server.on('listening', () => resolve(server)));
}

if (process.argv[2] === 'child') {
  const server = await serve((line) => process.send(line));
  process.on('message', () => process.exit());
  process.send(server.address().port);
}
