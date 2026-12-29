import { fork, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { on, once } from 'node:events';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const read = (name) => readFileSync(here(`./${name}.pem`));
/** A terminal gets its values in colour. */
const say = (who, ...values) => console.log(who, JSON.stringify(values));
const ca = read('ca1-cert');
const child = fork(here('./server.mjs'));
const said = on(child, 'message');
const next = async () => (await said.next()).value[0];
const port = await next();
const open = async (options) => {
  const socket = tls.connect({ port, ca, servername: 'agent1', ...options });
  await once(socket, 'secureConnect');
  return socket;
};
const closed = async (socket) => {
  socket.end();
  await once(socket.resume(), 'close');
};
const refused = async (options) => {
  const [error] = await once(tls.connect({ port, servername: 'agent1', ...options }), 'error');
  return error.code;
};

const one = await open({
  ALPNProtocols: ['echo/1'],
  cert: read('agent3-cert'),
  key: read('agent3-key'),
});
say('client', one.authorized, one.getProtocol(), one.getCipher().name, one.alpnProtocol);
say(
  'certificate',
  one.getPeerCertificate().subject.CN,
  one.getPeerX509Certificate().fingerprint256,
);
say('server', await next());
one.write('hello');
say('echo', String((await once(one, 'data'))[0]));
await closed(one);
say('server', await next());

// Both ways at once, more than any buffer on the way holds.
const two = await open({ maxVersion: 'TLSv1.2' });
await next();
const protocol = two.getProtocol();
const sent = randomBytes(5 << 20);
const digest = createHash('sha256');
two.end(sent);
for await (const part of two) digest.update(part);
const same = createHash('sha256').update(sent).digest('hex');
say('5 MiB', protocol, digest.digest('hex') === same);
await next();

let session;
const three = tls.connect({ port, ca, servername: 'agent1' });
three.once('session', (given) => {
  session = given;
});
await once(three, 'secureConnect');
await next();
if (!session) await once(three, 'session');
await closed(three);
await next();
const four = await open({ session });
say('again', four.isSessionReused(), await next());
await closed(four);
await next();

const five = await open({ servername: 'second.test', rejectUnauthorized: false });
say('second.test', five.getPeerCertificate().subject.CN, five.authorizationError, await next());
await closed(five);
await next();

// A certificate nobody vouches for, a wrong name, a program that speaks HTTP.
say('no ca', await refused({}), await next());
say('wrong name', await refused({ ca, servername: 'other.test' }), await next());
const plain = net.connect(port, 'localhost').on('error', () => {});
plain.write('GET / HTTP/1.1\r\n\r\n');
await once(plain.resume(), 'close');
say('http', await next());

const other = spawn(process.execPath, [here('./client.mjs'), String(port)]);
say('killed', (await next())[0]);
other.kill('SIGKILL');
while ((await next())[0] !== 'close');
child.send('stop');
const [code] = await once(child, 'exit');
say('exit', code);
