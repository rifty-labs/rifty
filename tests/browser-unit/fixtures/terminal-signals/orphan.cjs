// A parent that dies of the key lets go of its child: IPC and input end, and the child, which
// ignores the key, has nothing left to live for. `unref`: its loop holds no child, so once dead it
// has nothing to wait for, and the child still stops its own way.
const { execSync, fork, spawn } = require('node:child_process');
const role = process.argv[2];
if (role === 'child') {
  process.on('SIGINT', () => console.log('child ignores'));
  process.on('message', () => {});
  process.on('disconnect', () => console.log('child disconnected'));
  process.stdin.on('end', () => console.log('child input ends')).resume();
  process.on('exit', () => console.log('child exit'));
  console.log('child RD');
} else if (role === 'slow') {
  process.on('SIGINT', () => {
    console.log('child stops');
    setTimeout(() => {
      console.log(`child runs ${execSync('node orphan.cjs leaf')}`.trim());
      process.exit(0);
    }, 2000);
  });
  setInterval(() => {}, 1000);
  console.log('child RD');
} else if (role === 'leaf') console.log('leaf');
else if (role === 'unref') {
  process.on('exit', () => console.log('parent exit'));
  spawn(process.execPath, [__filename, 'slow'], { stdio: 'inherit' }).unref();
  setInterval(() => {}, 500);
} else fork(__filename, ['child'], { stdio: ['pipe', 'inherit', 'inherit', 'ipc'] });
