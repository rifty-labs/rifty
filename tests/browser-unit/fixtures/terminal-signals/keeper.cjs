// A supervisor: its worker has no listener and dies of the key. It must hear the key first, or it
// takes that for a crash and starts another. How it starts one: `direct`, `shell`, or `builtin`, a
// command that is no Node program.
const { spawn } = require('node:child_process');
const [role] = process.argv.slice(2);
if (role === 'worker') {
  console.log('worker RD');
  setInterval(() => {}, 1000);
} else {
  let stopping = false;
  const start = () => {
    const command = role === 'builtin' ? 'echo worker RD; sleep 9' : `node ${__filename} worker`;
    const worker =
      role === 'direct'
        ? spawn(process.execPath, [__filename, 'worker'], { stdio: 'inherit' })
        : spawn(command, { shell: true, stdio: 'inherit' });
    worker.on('exit', (code, signal) => {
      console.log(`worker ${stopping ? 'stopped' : 'crashed'} ${code} ${signal}`);
      if (!stopping) start();
    });
    process.once('SIGINT', () => {
      stopping = true;
      console.log('keeper stops');
      // A sh takes SIGTERM or SIGINT, whichever comes first.
      if (role === 'direct') worker.kill();
    });
  };
  start();
}
