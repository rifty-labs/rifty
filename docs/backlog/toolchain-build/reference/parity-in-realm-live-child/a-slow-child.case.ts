// G15: shared-realm case (no patchesSharedRealm, like cases/child_process/parent-disconnect-close.case.ts)
// whose same-realm Node child prints after the parent's default 1000 ms drain cap.
export default {
  cwd: '/project',
  setup: { files: { 'project/child.cjs': "setTimeout(() => console.log('child line'), 1250);" } },
  code: `
const { spawn } = require('node:child_process');
const child = spawn('node', ['/project/child.cjs'], { stdio: ['ignore', 'pipe', 'ignore'] });
child.stdout.on('data', () => console.log('from old child'));
child.on('exit', () => console.log('from old exit'));
`,
};
