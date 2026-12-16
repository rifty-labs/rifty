const [moment, then] = process.argv.slice(2);
const p = process.stdin;
const mark = (value) => process.stdout.write(`${value} `);
const bytes = (op, b) => mark(`${op}=${b === null ? 'null' : b.toString('hex')}`);
const fail = (e) => mark(`error=${e.code || e.name}`);
let paused = false;
function pause() {
  if (paused) return;
  paused = true;
  try {
    p.pause();
    if (then === 'resume') p.resume();
    if (then === 'read') bytes('read', p.read());
    if (then === 'iterate')
      (async () => {
        for await (const b of p) bytes('iter', b);
        mark('done');
      })().catch(fail);
  } catch (e) {
    fail(e);
  }
}
mark('start');
for (const e of ['pause', 'resume', 'end', 'close']) p.on(e, () => mark(e));
p.on('error', fail);
try {
  if (moment === 'readable') {
    p.on('readable', () => mark('readable'));
    pause();
  } else if (moment === 'read2') {
    bytes('read2', p.read(2));
    pause();
  } else {
    p.on('data', (b) => {
      bytes('data', b);
      if (moment === 'data') pause();
      if (moment === 'data-tick') process.nextTick(pause);
    });
    if (moment === 'now') pause();
    if (moment === 'microtask') queueMicrotask(pause);
    if (moment === 'tick') process.nextTick(pause);
    if (moment === 'immediate') setImmediate(pause);
  }
} catch (e) {
  fail(e);
}
