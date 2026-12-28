import type { NodeFileProgram } from './node-file-programs.ts';

/**
 * A program that ends with an immediate waiting, while its parent's connections close (#1735). Without
 * COI an installed bin runs in its parent's realm, whose immediates are one queue: the parent's events
 * hurry the child's.
 */
export const connectionCloseBesideAnExit: NodeFileProgram = {
  name: 'http-connection-close-beside-an-exit',
  files: {
    'main.js': `const http = require('node:http');
const { chmodSync, mkdirSync, writeFileSync } = require('node:fs');
const { exec } = require('node:child_process');
mkdirSync('node_modules/.bin', { recursive: true });
writeFileSync('node_modules/.bin/late', "#!/usr/bin/env node\\nrequire('../../late.js');\\n");
chmodSync('node_modules/.bin/late', 0o755);
const server = http.createServer((req, res) => res.end('ok'));
server.listen(0, '127.0.0.1', async () => {
  const { port } = server.address();
  let going = true;
  const get = () =>
    new Promise((ok) => {
      http.get({ port, host: '127.0.0.1', agent: false }, (res) => res.resume()).on('close', ok);
    });
  const load = (async () => { while (going) await get(); })();
  for (const how of ['exit', 'throw', 'end']) {
    await new Promise((ok) => {
      exec('node_modules/.bin/late ' + how, (error, stdout) => {
        console.log(how, error ? error.code : 0, JSON.stringify(stdout));
        ok();
      });
    });
  }
  going = false;
  await load;
  server.close();
});
`,
    'late.js': `const how = process.argv[2];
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
