const { exec, spawn } = require('node:child_process');
const seconds = process.argv[2];
const say = (what, code, signal, out) =>
  console.log(`${what} ${code} ${signal} [${out.trim().split('\n').sort().join('|')}]`);
const run = (what, args, file = 'timeout') =>
  new Promise((done) => {
    const child = spawn(file, args);
    let out = '';
    child.stdout.on('data', (data) => {
      out += data;
    });
    child.on('close', (code, signal) => done(say(what, code, signal, out)));
  });
Promise.all([
  run('tree', [seconds, 'node', 'server.cjs']),
  run('own', ['-p', seconds, 'node', 'server.cjs']),
  run('sleep', ['0.3', 'sleep', '5']),
  // `exec` gives timeout the process of sh; its program is a child of it all the same.
  run('taken', ['-c', 'exec timeout 2 node -e "setInterval(()=>{},1000)"'], 'sh'),
  new Promise((done) => {
    exec(`timeout -k ${seconds / 2} ${seconds} node server.cjs deaf`, (error, stdout) =>
      done(say('exec', error.code, error.signal, stdout)),
    );
  }),
]);
