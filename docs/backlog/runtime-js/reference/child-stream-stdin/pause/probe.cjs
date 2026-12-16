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
  if (/^(resume|read2)-/.test(moment)) {
    const [op, hops] = moment.split('-');
    const schedule = (i) => {
      try {
        if (i === hops.length) pause();
        else if (hops[i] === 't') process.nextTick(() => schedule(i + 1));
        else queueMicrotask(() => schedule(i + 1));
      } catch (e) {
        fail(e);
      }
    };
    if (op === 'resume') p.resume();
    else bytes('read2', p.read(2));
    schedule(0);
  } else if (moment === 'readable') {
    p.on('readable', () => mark('readable'));
    pause();
  } else if (moment === 'read2') {
    bytes('read2', p.read(2));
    pause();
  } else {
    let received = false;
    const start = () => {
      p.on('data', (b) => {
        received = true;
        bytes('data', b);
        if (moment === 'data') pause();
        if (moment === 'data-tick') process.nextTick(pause);
      });
      if (moment === 'now') pause();
      if (moment === 'microtask') queueMicrotask(pause);
      if (moment === 'tick') process.nextTick(pause);
      if (moment.endsWith('immediate'))
        setImmediate(() => {
          pause();
          if (process.argv[4] === 'verify')
            process.nextTick(() => {
              if (!received) {
                const b = Buffer.alloc(3);
                const n = require('node:fs').readSync(0, b, 0, 3, null);
                bytes('fd', b.subarray(0, n));
              }
            });
        });
    };
    if (moment === 'io-immediate') require('node:fs').stat(__filename, start);
    else if (moment === 'timer-immediate') setTimeout(start, 0);
    else start();
  }
} catch (e) {
  fail(e);
}
