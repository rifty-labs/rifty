// Two files: save each part under its name in an empty directory, then `node main.js`.
// kid.js
process.stdout.write('up');
if (process.send) process.on('message', () => {});
setTimeout(() => process.exit(0), 4000);
// main.js
// Sends a real SIGTERM to its own live child. The child read 2 and 4 setImmediate after its output's 'end'.
const { fork } = require('node:child_process');
const pid = (kid) => {
  try {
    return process.kill(kid.pid, 0);
  } catch (e) {
    return e.code;
  }
};
const once = (turns) =>
  new Promise((done) => {
    const kid = fork('kid.js', { silent: true });
    const log = [];
    kid.stdout.once('data', () =>
      setTimeout(() => {
        let read;
        const wasRead = new Promise((r) => {
          read = r;
        });
        kid.on('disconnect', () => log.push('disconnect'));
        kid.on('exit', () => log.push('exit'));
        kid.on('close', () =>
          wasRead.then(() => {
            console.log(turns, log.join('; '));
            done();
          }),
        );
        kid.stdout.on('end', async () => {
          log.push('end');
          for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
          log.push(`pid ${pid(kid)} signal ${kid.signalCode} connected ${kid.connected}`);
          read();
        });
        process.kill(kid.pid);
      }, 70),
    );
  });
(async () => {
  for (const turns of [2, 4]) for (let i = 0; i < 20; i++) await once(turns);
})();
