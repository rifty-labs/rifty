// A child's `sh` whose `exec` gave its place to a program that catches the key: one process, whose status it is.
const { spawn } = require('node:child_process');

if (process.argv[2] === 'child') {
  process.on('SIGINT', () => process.exit(4));
  setInterval(() => {}, 1e3);
  console.log('child RD');
} else {
  process.on('SIGINT', () => console.log('parent hears'));
  spawn('sh', ['-c', 'exec node replaced.cjs child'], { stdio: 'inherit' }).on(
    'exit',
    (code, signal) => console.log(`sh ended ${code} ${signal}`),
  );
}
