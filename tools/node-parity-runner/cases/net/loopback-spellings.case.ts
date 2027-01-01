/**
 * A loopback address in another spelling (C07): the numbers `getaddrinfo` reads (`127.1`, `0x7f.1`, `2130706433`,
 * `0`), `localhost` in capitals or with its dot. Node connects to its own server by each and looks each up;
 * `127.0.0.1.` and `%6Cocalhost` are no address and no name it finds.
 */
import type { ParityCase } from '../../src/types.ts';
import { pemKeys } from '../crypto/pem-keys.ts';

const program = String.raw`
const dns = require('node:dns');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const names = ['127.1', '127.0.1', '0x7f.1', '0x7f.0.0.1', '0177.0.0.1', '2130706433', '0x7f000001', '0',
  'LOCALHOST', 'LocalHost', 'localhost.', 'LOCALHOST.', '127.0.0.1.', '%6Cocalhost'];
const nowhere = ['127.0.0.1.', '%6Cocalhost'];
// A name's first address is of the machine's hosts file or resolver.
const named = (name) => /host/i.test(name);
let ports = [];
const mask = (text) => String(text).replace(/\d{4,5}/g, (d) => (ports.includes(+d) ? 'PORT' : d));
const told = (e) => mask([e.code, e.syscall, e.hostname, e.message].join(' '));
const raw = (args, name) => new Promise((done) => {
  let all = '';
  const socket = net.connect(...args);
  let remote;
  socket.on('connect', () => { remote = socket.remoteAddress; socket.write('GET / HTTP/1.1\r\nHost: raw\r\nConnection: close\r\n\r\n'); });
  socket.on('data', (d) => { all += d; }).on('error', (e) => done(told(e)));
  socket.on('close', () => all && done(all.split('\r\n')[0] + (named(name) ? '' : ' ' + remote)));
});
const get = (options) => new Promise((done) => {
  https.get(options, (res) => { let all = ''; res.on('data', (d) => { all += d; }).on('end', () => done(res.statusCode + ' ' + mask(all))); })
    .on('error', (e) => done(told(e)));
});
const lookup = (name) => new Promise((done) => dns.lookup(name, { family: 4 }, (e, address, family) => done(e ? told(e) : address + ' ' + family)));
const resolve4 = (name) => new Promise((done) => dns.resolve4(name, (e, found) => done(e ? told(e) : found.join(','))));
const tls = { key: fs.readFileSync('agent1-key.pem'), cert: fs.readFileSync('agent1-cert.pem') };
(async () => {
  // A name that is none is asked of no server here (declared, compat node:dns).
  for (const name of names.filter((name) => !nowhere.includes(name))) {
    console.log(name, 'lookup', await lookup(name));
    console.log(name, 'promises.lookup', await dns.promises.lookup(name, { family: 4 }).then(({ address, family }) => address + ' ' + family, told));
    // The resolver of the machine answers the name; a number is no name it is asked for.
    if (named(name)) console.log(name, 'resolve4', await resolve4(name));
  }
  for (const at of [undefined, '127.0.0.1']) {
    const server = http.createServer((req, res) => res.end('ok'));
    const secure = https.createServer(tls, (req, res) => res.end('tls ' + req.headers.host));
    await new Promise((done) => server.listen(0, at, done));
    await new Promise((done) => secure.listen(0, at, done));
    const port = server.address().port;
    const tlsPort = secure.address().port;
    ports = [port, tlsPort];
    for (const name of names) {
      console.log(at, name, 'net.connect(port, host)', await raw([port, name], name));
      console.log(at, name, 'net.connect({ host })', await raw([{ port, host: name }], name));
      // By the two that are none https.get refuses (compat node:dns) and http.get reaches the project (backlog net/url-canonical-host-reaches-the-project).
      if (!nowhere.includes(name)) console.log(at, name, 'https.get({ host })', await get({ host: name, port: tlsPort, rejectUnauthorized: false, agent: false }));
    }
    server.close();
    secure.close();
  }
})();
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: { files: { 'program.cjs': program, ...pemKeys('agent1-key', 'agent1-cert') } },
  code: `require('node:child_process').fork('program.cjs').on('close', (code) => console.log('exit', code));`,
};

export default c;
