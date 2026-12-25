// A supervisor with no signal listener: once it dies of Ctrl-C, nothing of it may run again.
const { fork } = require('node:child_process');
const fs = require('node:fs');
const { Worker, isMainThread } = require('node:worker_threads');
const atStop = (run) => {
  const poll = setInterval(() => {
    if (!fs.existsSync('stopping.txt')) return;
    clearInterval(poll);
    run();
  }, 50);
};
if (!isMainThread) atStop(() => fs.writeSync(1, 'thread lives\n'));
else if (process.argv[2] === 'worker') {
  // Its supervisor is gone, or is about to be: Node says so of a message it could not send.
  process.on('error', () => {});
  process.on('SIGINT', () => {
    fs.writeFileSync('stopping.txt', '');
    process.send('stopping');
    console.log('worker stops');
    setTimeout(() => {
      console.log('worker stopped');
      process.exit(0);
    }, 1000);
  });
  setInterval(() => {}, 1000);
  console.log('worker RD');
} else {
  const lives = (how) => {
    console.log(`supervisor lives: ${how}`);
    start();
  };
  const start = () => {
    const worker = fork(__filename, ['worker'], { stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
    worker.stdout.on('data', (chunk) => process.stdout.write(`> ${chunk}`));
    worker.stdout.on('end', () => lives('end'));
    for (const event of ['message', 'disconnect', 'exit', 'close'])
      worker.on(event, () => lives(event));
  };
  start();
  // Its own child: the terminal shows its lines whether the supervisor lives or not.
  fork(__filename, ['worker'], { stdio: 'inherit' });
  new Worker(__filename);
  atStop(() => lives('timer'));
  // A promise of the engine's own, no timer or event of Node's.
  const compiled = async () => {
    while (!fs.existsSync('stopping.txt'))
      await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    lives('promise');
  };
  compiled();
}
