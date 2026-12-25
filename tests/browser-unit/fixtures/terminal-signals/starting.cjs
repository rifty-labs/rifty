// The key comes while its `sh` is between two commands and this program is at work.
const { spawn } = require('node:child_process');

process.on('SIGINT', () => console.log('parent hears'));
const line = 'echo up; node -e "setInterval(() => {}, 1e3)"; echo NEXT';
const sh = spawn('sh', ['-c', line], { stdio: ['ignore', 'pipe', 'inherit'] });
sh.on('exit', (code, signal) => console.log(`sh ended ${code} ${signal}`));
sh.stdout.on('data', (text) => {
  console.log(`parent RD ${text}`);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_500);
});
