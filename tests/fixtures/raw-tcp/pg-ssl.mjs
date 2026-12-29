// pg with `ssl` and a server of the project that takes its SSLRequest, startup and one query.
import { readFileSync } from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import pg from 'pg';
const read = (n) => readFileSync(new URL(`./${n}.pem`, import.meta.url));
const msg = (type, ...parts) => {
  const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const i16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeInt16BE(n);
  return b;
};
const i32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
};
const ready = msg('Z', 'I');
const speak = (s) => {
  let started = false;
  s.on('error', () => {}).on('data', (d) => {
    if (!started) {
      started = true;
      s.write(Buffer.concat([msg('R', i32(0)), ready]));
      return;
    }
    if (d[0] === 0x51)
      s.write(
        Buffer.concat([
          msg('T', i16(1), 'over\0', i32(0), i16(0), i32(25), i16(-1), i32(-1), i16(0)),
          msg('D', i16(1), i32(7), 'TLSv1.3'.slice(0, 7)),
          msg('C', 'SELECT 1\0'),
          ready,
        ]),
      );
    if (d[0] === 0x58) s.end();
  });
};
const server = net.createServer((s) =>
  s.once('data', () => {
    s.write('S');
    speak(
      new tls.TLSSocket(s, { isServer: true, key: read('agent1-key'), cert: read('agent1-cert') }),
    );
  }),
);
await new Promise((ok) => server.listen(0, ok));
for (const ssl of [
  { ca: read('ca1-cert'), servername: 'agent1', checkServerIdentity: () => undefined },
  true,
  { rejectUnauthorized: false },
]) {
  const client = new pg.Client({
    host: 'localhost',
    port: server.address().port,
    user: 'u',
    database: 'd',
    password: 'p',
    ssl,
  });
  client.on('error', () => {});
  try {
    await client.connect();
    console.log(
      JSON.stringify((await client.query('select 1')).rows),
      client.connection.stream.encrypted,
    );
    await client.end();
  } catch (e) {
    console.log(e.code, e.message.split(';')[0]);
  }
}
server.close();
process.exit();
