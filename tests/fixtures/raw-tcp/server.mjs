// Servers of other protocols in JavaScript; the smallest answers their clients take.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2';
import { fromNodeSocket } from 'pg-gateway/node';
import Parser from 'redis-parser';
import { SMTPServer } from 'smtp-server';

const message = (type, ...parts) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};

const kinds = {
  /** Answers every query with its text. */
  postgres: () =>
    net.createServer((socket) =>
      fromNodeSocket(socket, {
        serverVersion: '16.3',
        auth: { method: 'password', getClearTextPassword: () => 'secret' },
        onMessage(data, { isAuthenticated }) {
          if (!isAuthenticated || data[0] !== 0x51) return;
          const text = Buffer.from(data).subarray(5, -1);
          const length = Buffer.alloc(4);
          length.writeInt32BE(text.length);
          return Buffer.concat([
            message('T', Buffer.from('000171000000000000000000000019ffffffffffff0000', 'hex')),
            message('D', Buffer.from([0, 1]), length, text),
            message('C', Buffer.from('SELECT 1\0')),
            message('Z', Buffer.from('I')),
          ]);
        },
      }),
    ),
  redis: () => {
    const store = new Map();
    const heard = new Set();
    const bulk = (v) => (v == null ? '$-1\r\n' : `$${Buffer.byteLength(String(v))}\r\n${v}\r\n`);
    const commands = {
      SET: (_, key, value) => store.set(key, value) && '+OK\r\n',
      GET: (_, key) => bulk(store.get(key)),
      INCR: (_, key) => `:${store.set(key, Number(store.get(key) ?? 0) + 1).get(key)}\r\n`,
      INFO: () => bulk('redis_version:7.0.0\r\nloading:0'),
      CLIENT: () => '+OK\r\n',
      SUBSCRIBE: (socket, name) =>
        heard.add(socket) && `*3\r\n$9\r\nsubscribe\r\n${bulk(name)}:1\r\n`,
      PUBLISH: (_, name, text) => {
        for (const s of heard) s.write(`*3\r\n$7\r\nmessage\r\n${bulk(name)}${bulk(text)}`);
        return `:${heard.size}\r\n`;
      },
    };
    return net.createServer((socket) => {
      const parser = new Parser({
        returnReply([name, ...args]) {
          if (name.toUpperCase() === 'QUIT') return socket.end('+OK\r\n');
          const answer = commands[name.toUpperCase()];
          socket.write(answer ? answer(socket, ...args) : `-ERR unknown command '${name}'\r\n`);
        },
        returnError: (error) => socket.destroy(error),
      });
      socket.on('data', (data) => parser.execute(data)).on('close', () => heard.delete(socket));
    });
  },
  /** Offers STARTTLS, as by default. */
  mail: () => {
    const server = new SMTPServer({
      authOptional: true,
      allowInsecureAuth: true,
      onAuth: ({ username }, _session, done) => done(null, { user: username }),
      onData(stream, { user }, done) {
        let bytes = 0;
        stream.on('data', (data) => {
          bytes += data.length;
        });
        stream.on('end', () =>
          done(null, `${user ?? 'nobody'} sent ${bytes > 400_000 ? 'much' : 'little'}`),
        );
      },
    });
    server.on('error', (error) => console.log('server', error.message));
    return server.server;
  },
  /** Speaks first. */
  mysql: () => {
    const server = mysql.createServer((connection) => {
      connection.serverHandshake({
        protocolVersion: 10,
        serverVersion: '8.0.0',
        connectionId: 1,
        statusFlags: 2,
        characterSet: 33,
        capabilityFlags: 0xffffff ^ 2048,
      });
      connection.on('error', () => {});
      const column = {
        catalog: 'def',
        schema: '',
        table: '',
        orgTable: '',
        name: 'q',
        orgName: 'q',
        characterSet: 33,
        columnLength: 384,
        columnType: 253,
        flags: 0,
        decimals: 0,
      };
      connection.on('query', (q) => connection.writeTextResult([{ q }], [column]));
    });
    return server._server;
  },
};

const listen = async (kind) => {
  const server = kinds[kind]();
  await once(server.listen(0, '127.0.0.1'), 'listening');
  return { port: server.address().port, stop: () => once(server.close(), 'close') };
};

const file = fileURLToPath(import.meta.url);
if (process.argv[1] === file) process.send((await listen(process.argv[2])).port);

/** `own`: in this process; else in a child. */
export async function serve(kind, own) {
  if (own) return listen(kind);
  const child = fork(file, [kind]);
  const [port] = await once(child, 'message');
  return {
    port,
    stop() {
      child.kill();
      return once(child, 'exit');
    },
  };
}
