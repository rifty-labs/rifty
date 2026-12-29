import type { ParityCase } from '../../src/types.ts';

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  cwd: '/project',
  setup: {
    links: { 'project/node_modules/.bin/tool': '../../tool.cjs' },
    files: {
      'project/tool.cjs': `#!/usr/bin/env node
process.on('message', m => { process.send(m + '!'); process.disconnect(); });
`,
    },
  },
  code: `
const fs = require('node:fs');
const { spawn } = require('node:child_process');
fs.chmodSync('tool.cjs', 0o755);
fs.mkdirSync('node_modules/.bin', {recursive:true});
// The browser hosts write only the files.
if (!fs.existsSync('node_modules/.bin/tool')) fs.symlinkSync('../../tool.cjs', 'node_modules/.bin/tool');
const env = { PATH: process.cwd() + '/node_modules/.bin:' + (process.env.PATH ?? '/usr/bin:/bin') };
(async () => {
  for (const file of ['./tool.cjs', 'tool']) {
    const c = spawn(file, [], { env, stdio: ['pipe','pipe','pipe','ipc'] });
    c.on('message', m => console.log(m));
    c.send(file);
    console.log(await new Promise(resolve => c.once('close', resolve)));
  }
})().catch(e => console.log(e.message));
`,
} satisfies ParityCase;
