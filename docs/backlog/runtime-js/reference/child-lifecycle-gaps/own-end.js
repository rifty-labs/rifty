// Two files: save each part under its name in an empty directory, then `node main.js`.
// ends.js
process.stdout.write('up');
const end = () => process.exit(5);
if (process.send) process.on('message', (m) => m === 'go' && end());
process.stdin.on('data', (d) => String(d).startsWith('go') && end());
setTimeout(() => process.exit(0), 4000);
// main.js
// No signal but 0. A child ends by itself (exit 5) at the parent's 'go'; what the parent reads right after.
const { spawn, fork } = require('node:child_process');
const pid = (kid) => {
  try {
    return process.kill(kid.pid, 0);
  } catch (e) {
    return e.code;
  }
};
const once = (api) =>
  new Promise((done) => {
    const kid = api === 'fork' ? fork('ends.js', { silent: true }) : spawn('node', ['ends.js']);
    const log = [];
    kid.on('exit', (code) => log.push(`exit ${code}`));
    kid.on('close', () => {
      console.log(api, log.join('; '));
      done();
    });
    const read = (when) => log.push(`${when}: pid ${pid(kid)} code ${kid.exitCode}`);
    kid.stdout.once('data', () =>
      setTimeout(async () => {
        if (api === 'fork') kid.send('go');
        else kid.stdin.write('go');
        await null;
        read('microtask');
        await new Promise((r) => setImmediate(r));
        read('setImmediate');
      }, 70),
    );
  });
(async () => {
  for (const api of ['spawn', 'fork']) for (let i = 0; i < 20; i++) await once(api);
})();
