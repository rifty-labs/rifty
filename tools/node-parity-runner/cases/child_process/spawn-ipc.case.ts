import type { ParityCase } from '../../src/types.ts';

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 4,
  cwd: '/project',
  setup: {
    files: {
      'project/spawn-peer.cjs': `
const mode = process.argv[2];
process.channel.unref();
process.channel.ref();
process.on('message', ({ value }) => {
  if (mode === 'die') return process.exit(9);
  process.send([typeof process.send, process.connected, value instanceof Date, new Date(0)]);
  if (mode === 'child') process.disconnect();
});
process.on('disconnect', () => {
  console.log('peer', process.connected, process.channel);
  process.exitCode = 7;
});
`,
    },
  },
  code: `
const { spawn } = require('node:child_process');
const { execPath, cwd } = require('node:process');
async function run(mode, serialization, ...skip) {
  const stdio = ['pipe', 'pipe', 'pipe', ...skip, 'ipc'];
  const c = spawn(mode === 'parent' ? 'node' : execPath, ['spawn-peer.cjs', mode], {
    cwd: cwd(), stdio, serialization,
  });
  console.log(mode, c.connected, c.channel.unref(), c.channel.ref(), JSON.stringify(c.stdio.slice(3)));
  const events = [];
  let out = '';
  c.stdout.on('data', chunk => { out += chunk });
  c.on('message', ([send, connected, date, reply]) => {
    events.push([send, connected, date, reply instanceof Date]);
    if (mode === 'parent') c.disconnect();
    if (mode === 'kill') c.kill();
  });
  for (const name of ['disconnect','exit','close'])
    c.on(name, (...args) => events.push([name, c.connected, c.channel, ...args]));
  console.log(c.send({value: new Date(0)}));
  // Node leaves 'close' pending when the parent disconnects.
  await Promise.all([
    new Promise(resolve => c.stdout.once('end', resolve)),
    new Promise(resolve => c.once(mode === 'parent' ? 'exit' : 'close', resolve)),
  ]);
  console.log(JSON.stringify([events, out, c.exitCode, c.signalCode, c.killed]));
  await new Promise(resolve => c.send('late', e => { console.log(e.code); resolve() }));
}
(async () => {
  await run('child', 'json');
  await run('parent', 'advanced', 'ignore', null);
  await run('die');
  await run('kill');
})().catch(e => console.log(e.name, e.message));
`,
} satisfies ParityCase;
