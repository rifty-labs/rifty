const child = require('node:child_process').spawn('node', ['worker.cjs', 'child'], {
  stdio: 'inherit',
});
process.on('SIGINT', () => console.log('parent waits'));
child.on('exit', (code, signal) => console.log(`child ended ${code} ${signal}`));
