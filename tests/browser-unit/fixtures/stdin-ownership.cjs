const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const [role, how, when, mode] = process.argv.slice(2);
const write = (value) => fs.writeSync(1, value);
const node = process.execPath;
if (role === 'leaf') {
  const b = Buffer.alloc(4);
  let n = 0;
  while (n < (mode === 'eof' ? 4 : 3)) {
    const count = fs.readSync(0, b, n, b.length - n, null);
    if (!count) break;
    n += count;
  }
  write(`leaf=${b.toString('utf8', 0, n)} `);
} else if (role === 'middle') {
  const p = process.stdin;
  const inherit = () => {
    p.pause();
    process.nextTick(() => {
      write('paused ');
      const args = [__filename, 'leaf', how, when, mode];
      const options = { stdio: 'inherit' };
      const done = (code) => write(`code=${code} buffered=${p.readableLength ?? '-'}`);
      if (how === 'sync') done(spawnSync(node, args, options).status);
      else spawn(node, args, options).on('close', done);
    });
  };
  p.on('data', (b) => {
    write(`middle=${b} `);
    if (when === 'inside') inherit();
    if (when === 'data-tick') process.nextTick(inherit);
  });
  if (when === 'before') inherit();
} else {
  const run = async (how, when, mode) => {
    const c = spawn(node, [__filename, 'middle', how, when, mode]);
    const timer = setTimeout(() => c.kill(), 7000);
    let log = '';
    let sent = false;
    function send() {
      sent = true;
      if (mode === 'eof') c.stdin.end('abc');
      else c.stdin.write('abc');
    }
    c.stdin.on('error', () => {});
    c.stdout.on('data', (b) => {
      log += b;
      if (!sent && log.includes('paused')) send();
    });
    c.stderr.on('data', (b) => {
      log += b;
    });
    if (when === 'before') send();
    else c.stdin.write('P');
    const status = await new Promise((resolve) => c.on('close', resolve));
    clearTimeout(timer);
    console.log(how, when, mode, log, `exit=${status}`);
  };
  (async () => {
    for (const how of ['sync', 'async'])
      for (const when of ['before', 'inside', 'data-tick'])
        for (const mode of ['data', 'eof']) await run(how, when, mode);
  })();
}
