// pnpm -s test:parity same-realm docs/backlog/runtime-js/reference/parent-port-early-messages
// `- ` Node, `+ ` rifty: a thread in its parent's realm (no kernel Worker), no preload.
const files = {
  'thread.mjs': `import { parentPort as port } from 'node:worker_threads';
let state = 'init';
port.on('message', async (m) => { port.postMessage(state + ' ' + m); await null; state = 'ready'; port.postMessage('microtask ' + m); });`,
};
export default {
  setup: { files },
  code: `
const { Worker } = require('node:worker_threads');
const worker = new Worker(require('node:path').resolve('thread.mjs'));
const got = [];
for (const message of ['a', 'b', 'c']) worker.postMessage(message);
worker.on('message', (message) => {
  got.push(message);
  if (message === 'microtask c') { console.log(got.join(', ')); worker.terminate(); }
});
`,
};
