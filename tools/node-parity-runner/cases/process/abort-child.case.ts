import type { ParityCase } from '../../src/types.ts';

/**
 * `process.abort()`: SIGABRT no listener catches, no `'exit'`, nothing after it runs. V8's native stack
 * trace, which Node leaves on stderr, is not written here.
 */
const children: Readonly<Record<string, string>> = {
  'plain.js': `process.stdout.write('before\\n');
process.on('exit', () => process.stdout.write('exit\\n'));
process.on('SIGABRT', () => process.stdout.write('caught\\n'));
process.on('SIGIOT', () => process.stdout.write('caught as signal-exit\\n'));
process.on('removeListener', () => process.stdout.write('removed\\n'));
try { process.abort(); } finally { process.stdout.write('finally\\n'); }
process.stdout.write('after\\n');`,
  'later.mjs': `import { abort } from 'node:process';
await 0;
setTimeout(() => { process.stdout.write('timer\\n'); abort(); process.stdout.write('after\\n'); }, 1);
setTimeout(() => process.stdout.write('late\\n'), 200);`,
};

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: Object.keys(children).length,
  cwd: '/project',
  setup: {
    files: Object.fromEntries(
      Object.entries(children).map(([name, source]) => [`project/${name}`, source]),
    ),
  },
  code: `
    const { fork } = require('node:child_process');
    const cwd = require('node:process').cwd();
    const run = (file) => new Promise((resolve) => {
      const child = fork(file, [], { cwd, stdio: ['ignore', 'pipe', 'ignore', 'ipc'] });
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
      child.once('close', (code, signal) => resolve({ file, stdout, code, signal }));
    });
    (async () => {
      for (const file of ${JSON.stringify(Object.keys(children))}) console.log(JSON.stringify(await run(file)));
    })();
  `,
} satisfies ParityCase;
