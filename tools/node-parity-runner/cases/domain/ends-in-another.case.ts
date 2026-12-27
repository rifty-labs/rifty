import { runPrograms } from './run-programs.ts';

// Made in no domain, ended or sent from inside one: heard in none, and so is what the listener starts.
export default runPrograms({
  'ends-in-another.js': `
const http = require('node:http'), net = require('node:net'), domain = require('node:domain');
const w = domain.create();
w.on('error', (e) => seen.push('the domain got ' + e.message));
process.on('uncaughtException', (e) => seen.push('the process got ' + e.message));
const seen = [];
const at = (what) => seen.push(what + (process.domain === w ? ' in it' : ' in none'));
const running = setInterval(() => {}, 1000);
let left = 5;
const over = () => {
  if (--left > 0) return;
  clearInterval(running);
  server.close();
  peer.close();
  console.log(seen.sort().join('\\n'));
};
const closes = (socket, name) => socket.on('close', () => {
  at(name);
  setTimeout(() => { at(name + ', its timer'); over(); }, 1);
  throw new Error(name);
});
const server = http.createServer((req) => {
  closes(req.socket, 'server socket');
  w.run(() => setTimeout(() => req.socket.destroy(), 20));
});
const peer = net.createServer((c) => c.on('error', () => {}).resume());
peer.listen('./peer.sock', () => {
  const s = net.connect('./peer.sock', () => w.run(() => s.destroy()));
  closes(s, 'path socket');
  const late = net.connect('./peer.sock', () => w.run(() => late.write(Buffer.alloc(500000), () => { at('write'); late.destroy(); })));
  closes(late, 'path socket after a late write');
});
server.listen(0, () => {
  const { port } = server.address();
  const s = net.connect(port, () => w.run(() => s.destroy()));
  closes(s, 'port socket');
  http.get({ port, agent: false }).on('error', () => {});
});
process.on('SIGUSR2', () => {
  at('signal');
  w.run(() => setTimeout(() => at('a timer of the domain'), 1));
  at('signal, after');
  setTimeout(over, 20);
});
w.run(() => setTimeout(() => { process.kill(process.pid, 'SIGUSR2'); at('sent'); }, 1));
`,
});
