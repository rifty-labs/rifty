import type { ParityCase } from '../../src/types.ts';

/** A child's program keeps strings that look like what the loader writes into a source. */
const c: ParityCase = {
  patchesSharedRealm: true,
  kind: 'esm',
  cwd: '/project',
  setup: {
    files: {
      'project/child.js': `console.log(['ªmport(1)', 'ªunction', 'ªc.r;', '\\u00AA'].join(' '));`,
    },
  },
  code: `
    import { execFile } from 'node:child_process';
    import nodeProcess from 'node:process';
    const executable = nodeProcess.versions.rifty ? 'node' : nodeProcess.execPath;
    execFile(executable, ['child.js'], { cwd: nodeProcess.cwd() }, (error, stdout, stderr) => {
      console.log(error && error.message, JSON.stringify(stdout), stderr);
    });
  `,
};

export default c;
