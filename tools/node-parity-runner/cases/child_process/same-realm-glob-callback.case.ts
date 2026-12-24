import type { ParityCase } from '../../src/types.ts';

/** `fs.glob`'s callback runs as its same-realm child's; its throw ends that child, not the parent. */
export default {
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/child.js': `
        setTimeout(() => {}, 5000); // the child outlives the walk; the throw ends it
        require('fs').glob('*.js', (error, files) => {
          console.log(files, Function('return process')() === process);
          throw new Error('from the callback');
        });
      `,
    },
  },
  code: `
    const child = require('child_process').spawn('node', ['child.js']);
    let err = '';
    child.stdout.on('data', (chunk) => process.stdout.write(chunk));
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('close', (code) => console.log('close', code, err.includes('Error: from the callback')));
  `,
} satisfies ParityCase;
