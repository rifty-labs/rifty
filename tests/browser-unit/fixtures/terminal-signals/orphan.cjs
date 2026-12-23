// A parent that dies of the key lets go of its child: IPC and input end, and the child, which
// ignores the key, has nothing left to live for.
const { fork } = require('node:child_process');
if (process.argv[2]) {
  process.on('SIGINT', () => console.log('child ignores'));
  process.on('message', () => {});
  process.on('disconnect', () => console.log('child disconnected'));
  process.stdin.on('end', () => console.log('child input ends')).resume();
  process.on('exit', () => console.log('child exit'));
  console.log('child RD');
} else fork(__filename, ['child'], { stdio: ['pipe', 'inherit', 'inherit', 'ipc'] });
