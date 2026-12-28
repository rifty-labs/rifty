// Each server reads the handshake of its clients and answers it: with a token or not at all.
import { createServer } from 'node:http';
import { GraphQLObjectType, GraphQLSchema, GraphQLString } from 'graphql';
import { useServer } from 'graphql-ws/use/ws';
import { Server } from 'socket.io';
import { WebSocketServer } from 'ws';

const chat = new WebSocketServer({ noServer: true, perMessageDeflate: true });
chat.on('headers', (headers) => headers.push('Set-Cookie: a=1', 'Set-Cookie: b=2'));
chat.on('connection', (socket, req) => {
  const { authorization, origin, host, cookie, 'x-test': test } = req.headers;
  const extensions = req.headers['sec-websocket-extensions'];
  socket.send(
    JSON.stringify([authorization, origin, host.replace(/\d+/, 'PORT'), cookie, test, extensions]),
  );
  socket.on('message', (data) => socket.send(`${data.length} back`));
});

const guarded = new WebSocketServer({
  noServer: true,
  verifyClient: ({ req }, done) =>
    done(req.headers.authorization === 'Bearer t', 403, 'no token', { 'X-Why': 'token' }),
});

const text = { type: GraphQLString };
const graphql = new WebSocketServer({ noServer: true });
useServer(
  {
    schema: new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: { who: { ...text, resolve: (_, _args, who) => who } },
      }),
      subscription: new GraphQLObjectType({
        name: 'Subscription',
        fields: {
          count: {
            ...text,
            async *subscribe() {
              yield { count: 'one' };
              yield { count: 'two' };
            },
          },
        },
      }),
    }),
    context: ({ extra }) => extra.request.headers['x-user'],
  },
  graphql,
);

export function start() {
  const http = createServer((_req, res) => res.writeHead(426).end('a WebSocket, please'));
  const io = new Server(http, {
    allowRequest: (req, done) => done(null, req.headers['x-room'] !== 'closed'),
  });
  io.on('connection', (socket) => {
    const { headers } = socket.handshake;
    socket.emit('you', [headers.authorization, headers['x-room']]);
  });
  const handled = { '/chat': chat, '/guarded': guarded, '/graphql': graphql };
  http.on('upgrade', (req, socket, head) => {
    const server = handled[req.url];
    if (server)
      return server.handleUpgrade(req, socket, head, (ws) => server.emit('connection', ws, req));
    if (req.url === '/bare') return socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
    if (req.url !== '/body') return;
    const body = JSON.stringify({ error: 'sign in' });
    socket.write(
      `HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nWWW-Authenticate: Bearer\r\n\r\n${body}`,
    );
    socket.destroy();
  });
  // A server that hears no 'upgrade' answers it as any request.
  const page = createServer((_req, res) => res.writeHead(426).end('a WebSocket, please'));
  const listen = (server) =>
    new Promise((resolve) => server.listen(0, () => resolve(server.address().port)));
  return Promise.all([listen(http), listen(page)]);
}

if (process.argv[2] === 'child') process.send(await start());
