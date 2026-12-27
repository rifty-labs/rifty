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
  // `process.domain` assigned by the program: a domain nobody entered, or no domain at all.
  'assigned.js': `
const net = require('node:net'), domain = require('node:domain');
const named = (name) => Object.assign(domain.create(), { name }).on('error', (e) => console.log(name + ' got ' + e.message));
const d = named('d'), w = named('w');
const at = (what) => console.log(what, process.domain?.name ?? 'none');
process.on('uncaughtException', (e) => console.log('the process got ' + e.message));
const running = setInterval(() => {}, 1000);
const peer = net.createServer((c) => c.on('error', () => {}).resume());
const ways = {
  'a domain, inside another': (end) => w.run(() => { process.domain = d; end(); }),
  'a domain, inside none': (end) => { process.domain = d; end(); },
  'no domain': (end) => w.run(() => { process.domain = { name: 'fake' }; end(); }),
};
peer.listen('./assigned.sock', async () => {
  for (const [way, inside] of Object.entries(ways))
    await new Promise((next) => {
      const s = net.connect('./assigned.sock', () => inside(() => {
        s.destroy();
        at(way + ', after destroy()');
        setTimeout(() => at('timer'), 1);
      }));
      s.on('close', () => { at('close'); setTimeout(next, 20); throw new Error('close'); });
    });
  peer.close();
  clearInterval(running);
});
`,
  // Thrown by what a domain called and does not own: the process's, and the domain goes on.
  'throws.js': `
const domain = require('node:domain');
const named = (name) => Object.assign(domain.create(), { name }).on('error', (e) => console.log(name + ' got ' + e.message));
const w = named('w'), o = named('o');
const at = (what) => console.log(what, process.domain?.name ?? 'none');
process.on('uncaughtException', (e) => at('the process got ' + e.message));
process.on('SIGUSR2', () => { at('signal'); throw new Error('signal'); });
o.run(() => setTimeout(() => {
  w.run(() => process.kill(process.pid, 'SIGUSR2'));
  at('sent');
  setTimeout(() => { at('later'); throw new Error('own'); }, 20);
}, 1));
setTimeout(() => at('end'), 60);
`,
});
