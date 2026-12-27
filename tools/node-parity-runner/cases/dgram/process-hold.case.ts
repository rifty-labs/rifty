import type { ParityCase } from '../../src/types.ts';

/** A bound socket holds its process until `close` or `unref`; what nobody has is an `'error'` event. */
const c: ParityCase = {
  kind: 'child-worker',
  cwd: '/project',
  expectedPhysicalWorkers: 8,
  setup: {
    files: {
      'project/main.cjs': `
const dgram = require('node:dgram');
process.on('exit', (code) => console.log('exit', code));
const socket = dgram.createSocket('udp4');
const sent = () => console.log('sent');
({
  bound: () => socket.send('x', 8125, sent),
  unref: () => socket.send('x', 8125, () => { sent(); socket.unref(); }),
  'unref first': () => socket.unref().send('x', 8125, sent),
  unbound: () => console.log('made'),
  refused: () => socket.connect(8125, () => socket.send('x', sent)),
  // The loop never comes to read it.
  'refused, unref': () => socket.connect(8125, () => { socket.unref(); socket.send('x', sent); }),
  'refused, unref, a timer': () => {
    socket.on('error', (error) => console.log(error.code));
    socket.connect(8125, () => { socket.unref(); socket.send('x', sent); setTimeout(() => console.log('timer'), 200); });
  },
  caught: () => {
    process.on('uncaughtException', (error) => { console.log('caught', error.code); socket.close(); });
    socket.connect(8125, () => socket.send('x', sent));
  },
})[process.argv[2]]();
`,
    },
  },
  code: `const { spawn } = require('node:child_process');
const run = (how) => new Promise((done) => {
  const child = spawn('node', ['main.cjs', how], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let error = '';
  child.stdout.on('data', (data) => {
    out += data;
    if (how === 'bound') setTimeout(() => child.kill(), 300);
  });
  child.stderr.on('data', (data) => { error += data; });
  child.on('close', (code, signal) => done([how, out, code, signal, /recvmsg ECONNREFUSED/.test(error)].join(' ')));
});
Promise.all(['bound', 'unref', 'unref first', 'unbound', 'refused', 'refused, unref', 'refused, unref, a timer', 'caught'].map(run)).then((all) => console.log(all.join('\\n')));
`,
};
export default c;
