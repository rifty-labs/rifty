import '../../src/builtins/index.ts';
import { createServer } from 'node:http';
import { setImmediate } from 'node:timers/promises';
import { spawn } from '../../src/builtins/child_process.ts';
import { installNodeFetch } from '../../src/builtins/fetch/install.ts';
import { writeFileSync } from '../../src/builtins/fs.ts';
import { activeRefs } from '../../src/internal/event-loop-keepalive.ts';

// Initialize Node’s lazy host dispatcher before the guest captures it.
await (await fetch('data:,')).text();
installNodeFetch();
globalThis.processes = [];
// No guest continuation to keep the process alive while the host waits for headers.
const stalled = Promise.withResolvers();
const server = createServer((_, response) => stalled.resolve(response));
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
writeFileSync(
  '/child.cjs',
  `
  processes.push(new WeakRef(process));
  setTimeout(() => process.exit(7), 5000).unref();
  fetch('data:text/plain,' + 'x'.repeat(65537)).then(async res => {
    if (process.argv[2] === 'partial') {
      await res.body.getReader({ mode: 'byob' }).read(new Uint8Array(1));
    } else {
      setTimeout(() => process.exit(3), 0);
    }
  });
`,
);
const codes = [];
for (const mode of ['partial', 'exit']) {
  const child = spawn('node', ['/child.cjs', mode]);
  const deadline = setTimeout(() => child.kill('SIGKILL'), 10000);
  child.stdin.end();
  codes.push(await new Promise((resolve) => child.once('close', resolve)));
  clearTimeout(deadline);
}
writeFileSync(
  '/stall.cjs',
  `
  processes.push(new WeakRef(process));
  fetch('http://127.0.0.1:${server.address().port}/');
`,
);
const pending = spawn('node', ['/stall.cjs']);
pending.stdin.end();
const closed = new Promise((resolve) => pending.once('close', (_, signal) => resolve(signal)));
const response = await stalled.promise;
pending.kill('SIGTERM');
codes.push(await closed);
for (let i = 0; i < 10; i++) {
  await setImmediate();
  globalThis.gc();
}
console.log(
  JSON.stringify({ codes, refs: activeRefs(), retained: processes.map((ref) => !!ref.deref()) }),
);
response.end();
server.close();
