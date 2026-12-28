import type { ParityCase } from '../../src/types.ts';

export default {
  code: `
const cp = require('node:child_process');
const { execPath } = require('node:process');
for (const method of ['spawnSync','execFileSync','spawn','fork']) {
  const pipes = ['pipe', 'pipe', 'pipe', 'ipc'];
  if (!method.endsWith('Sync')) pipes.push('ipc');
  for (const stdio of [pipes, ['ipc', 'ipc']]) {
    try { cp[method](execPath, [], { stdio }); }
    catch (e) { console.log(method, e.name, e.code, e.message); }
  }
}
// No process: the channel is open until the failure is told.
const failed = (file, options) => new Promise((resolve) => {
  const child = cp.spawn(file, ['x'], { stdio: ['pipe', 'pipe', 'pipe', 'ipc'], ...options });
  const events = [];
  for (const name of ['spawn', 'error', 'disconnect', 'exit', 'close'])
    child.on(name, (value) => events.push([name, child.connected, value?.code ?? value]));
  const shape = [child.connected, typeof child.send, typeof child.disconnect, child.channel == null, child.pid, child.stdio.length];
  const sent = child.send('x', (e) => events.push(['sent', e?.code]));
  setTimeout(() => { console.log(JSON.stringify([shape, sent, events])); resolve(); }, 200);
});
(async () => {
  await failed('missing-cmd');
  await failed(execPath, { cwd: '/nope' });
})();
`,
} satisfies ParityCase;
