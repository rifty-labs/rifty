import type { ParityCase } from '../../src/types.ts';

/** Each program in a process of its own, as in the product: its stdout and how it ended. */
export const runPrograms = (programs: Readonly<Record<string, string>>): ParityCase => ({
  kind: 'child-worker',
  drainCapMs: 60_000,
  expectedPhysicalWorkers: Object.keys(programs).length,
  setup: { files: { ...programs, 'tmp/.keep': '' } },
  code: `
    const { spawn } = require('node:child_process');
    const run = (file) => new Promise((resolve) => {
      const child = spawn(process.execPath, [file], { stdio: ['ignore', 'pipe', 'ignore'] });
      let text = '';
      child.stdout.setEncoding('utf8').on('data', (chunk) => { text += chunk; });
      child.on('close', (code, signal) => resolve(\`== \${file}\\n\${text}ended \${code} \${signal}\`));
    });
    Promise.all(${JSON.stringify(Object.keys(programs))}.map(run)).then((all) => console.log(all.join('\\n')));
  `,
});
