import type { NodeFileProgram } from './node-file-programs.ts';

/**
 * A child that ends with an immediate waiting, while its parent's connections close (#1735). Without
 * COI both run in one realm, whose immediates are one queue: the parent's events hurry the child's.
 */
export const connectionCloseBesideAnExit: NodeFileProgram = {
  name: 'http-connection-close-beside-an-exit',
  files: {
    'main.js': `const http = require('node:http');
const { spawn } = require('node:child_process');
const server = http.createServer((req, res) => res.end('ok'));
server.listen(0, '127.0.0.1', async () => {
  const { port } = server.address();
  let going = true;
  const get = () => new Promise((ok) => http.get({ port, host: '127.0.0.1', agent: false }, (res) => res.resume()).on('close', ok));
  const load = (async () => { while (going) await get(); })();
  for (const how of ['exit', 'throw', 'end']) {
    const child = spawn(process.execPath, ['child.js', how], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (data) => (out += data));
    child.stderr.resume();
    const code = await new Promise((ok) => child.on('close', ok));
    console.log(how, code, JSON.stringify(out));
  }
  going = false;
  await load;
  server.close();
});
`,
    'child.js': `const how = process.argv[2];
process.on('exit', (code) => {
  setImmediate(() => console.log('LATE after exit'));
  console.log('exit ' + code);
});
setTimeout(() => {
  setImmediate(() => console.log(how === 'end' ? 'immediate' : 'LATE'));
  if (how === 'exit') process.exit(3);
  if (how === 'throw') throw new Error('mine');
}, 20);
`,
  },
  argv: ['main.js'],
};
