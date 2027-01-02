// A parent that gives a `node` child every kind of output but 'pipe' (B44), and what it gives the child: asked of
// Node and of rifty's same-realm host by `same-realm-non-pipe-output.spec.ts`, 20 runs a row by hand
// (`node <this> <runs> <row-regexp>`). Prints `ROW [row, {answer: runs}]`, then `END`. An answer: `main`, what a sink
// other than 'pipe' shows, kept as on `main`; `pipe`, what the parent read of another stream of the child through 'pipe'.
const cp = require('node:child_process');
const fs = require('node:fs');
const { Readable } = require('node:stream');
const RUNS = Number(process.argv[2] ?? 3);
const ONLY = new RegExp(process.argv[3] ?? '.');
const w = (name, body) => fs.writeFileSync(`${name}.js`, body);
const lines = (s) =>
  s
    .split('\n')
    .filter((l) => /^(o\d|e\d|p\d|m\d|c|n\d+|got .*)$/.test(l))
    .join('|');
const nLine = (s) => /n\d+/.exec(s)?.[0] ?? '';
const read = (f) => {
  try {
    return lines(fs.readFileSync(f, 'utf8').replace(/\0/g, ''));
  } catch {
    return 'none';
  }
};
const MOMENT = {
  body: (b) => b,
  tick: (b) => `process.nextTick(() => { ${b} });`,
  timer: (b) => `setTimeout(() => { ${b} }, 5);`,
};
const END = { self: '', exit3: 'process.exit(3);' };
for (const m in MOMENT)
  for (const e in END)
    w(
      `l-${m}-${e}`,
      `console.log('o1'); console.error('e1'); ${MOMENT[m](`console.log('o2'); console.error('e2'); ${END[e]}`)}`,
    );
const LEAVES = Object.keys(MOMENT).flatMap((m) => Object.keys(END).map((e) => `${m}-${e}`));
const rows = {};
let id = 0;
const fresh = () => `x${++id}`;
const code = (c, done, more, pipe) =>
  c.on('close', (status, signal) =>
    done({ main: [status, signal, ...(more ? more() : [])], ...(pipe ? { pipe: pipe() } : {}) }),
  );
const collect = (stream) => {
  const got = { s: '' };
  stream?.on('data', (d) => {
    got.s += d;
  });
  return got;
};

// inherited: the nested parent hands on its own output; the grandparent reads it through 'pipe'.
const MID = {
  inherit: "'inherit'",
  'process.stdout': '[0, process.stdout, process.stderr]',
  'fd 1': '[0, 1, 2]',
};
for (const m in MID)
  w(
    `mid-${m.replace(/\W/g, '')}`,
    `require('child_process').spawn('node', [process.argv[2]], { stdio: ${MID[m]} }).on('close', (c) => { console.log('m1'); process.exitCode = c; });`,
  );
for (const m in MID)
  for (const leaf of LEAVES)
    rows[`inherited: ${m} of a nested parent, ${leaf}`] = (done) => {
      const c = cp.spawn('node', [`mid-${m.replace(/\W/g, '')}.js`, `l-${leaf}.js`]);
      const o = collect(c.stdout);
      const e = collect(c.stderr);
      code(c, done, () => [lines(o.s), lines(e.s)]);
    };
// inherited: the root's own output, between marks (this host prints each write on a line of its own).
const ROOT = LEAVES.map((leaf) => `inherited: the root's own stdout, ${leaf}`);
// file: an fd for stdout, one for both, a `fs.WriteStream`; a file a grandchild inherits from its parent.
const inFile = (stdio, leaf, done, args = []) => {
  const x = fresh();
  const fd = fs.openSync(x, 'w');
  code(cp.spawn('node', [...args, `l-${leaf}.js`], { stdio: stdio(fd) }), done, () => {
    fs.closeSync(fd);
    const r = read(x);
    fs.unlinkSync(x);
    return [r];
  });
};
w(
  'mid-file',
  "require('child_process').spawn('node', [process.argv[2]], { stdio: 'inherit' }).on('close', (c) => { process.exitCode = c; });",
);
for (const leaf of LEAVES) {
  rows[`file: fd for stdout, ${leaf}`] = (done) =>
    inFile((fd) => ['ignore', fd, 'ignore'], leaf, done);
  rows[`file: fd for both, ${leaf}`] = (done) => inFile((fd) => ['ignore', fd, fd], leaf, done);
  rows[`file: a grandchild inherits it, ${leaf}`] = (done) =>
    inFile((fd) => ['ignore', fd, fd], leaf, done, ['mid-file.js']);
  rows[`file: fs.WriteStream, ${leaf}`] = (done) => {
    const x = fresh();
    const ws = fs.createWriteStream(x);
    ws.on('open', () =>
      code(cp.spawn('node', [`l-${leaf}.js`], { stdio: ['ignore', ws, ws] }), done, () => {
        ws.destroy();
        const r = read(x);
        fs.unlinkSync(x);
        return [r];
      }),
    );
  };
  // stream: another child's stdin.
  rows[`stream: another child's stdin, ${leaf}`] = (done) => {
    const to = cp.spawn('node', ['cat.js']);
    const got = collect(to.stdout);
    let status;
    to.on('close', () => done({ main: [status, lines(got.s)] }));
    cp.spawn('node', [`l-${leaf}.js`], { stdio: ['ignore', to.stdin, to.stdin] }).on(
      'close',
      (c) => {
        status = c;
        to.stdin.end();
      },
    );
  };
  rows[`ignore: ${leaf}`] = (done) =>
    code(cp.spawn('node', [`l-${leaf}.js`], { stdio: 'ignore' }), done);
  // mixed: one stream a 'pipe', the other a file or another child's stdin.
  rows[`mixed: stdout pipe, stderr file, ${leaf}`] = (done) => {
    const x = fresh();
    const fd = fs.openSync(x, 'w');
    const c = cp.spawn('node', [`l-${leaf}.js`], { stdio: ['ignore', 'pipe', fd] });
    const o = collect(c.stdout);
    code(
      c,
      done,
      () => {
        fs.closeSync(fd);
        const r = read(x);
        fs.unlinkSync(x);
        return [r];
      },
      () => [lines(o.s)],
    );
  };
  rows[`mixed: stdout file, stderr pipe, ${leaf}`] = (done) => {
    const x = fresh();
    const fd = fs.openSync(x, 'w');
    const c = cp.spawn('node', [`l-${leaf}.js`], { stdio: ['ignore', fd, 'pipe'] });
    const e = collect(c.stderr);
    code(
      c,
      done,
      () => {
        fs.closeSync(fd);
        const r = read(x);
        fs.unlinkSync(x);
        return [r];
      },
      () => [lines(e.s)],
    );
  };
  rows[`mixed: stdout pipe, stderr another child's stdin, ${leaf}`] = (done) => {
    const to = cp.spawn('node', ['cat.js']);
    const got = collect(to.stdout);
    let status;
    let out;
    to.on('close', () => done({ main: [status, lines(got.s)], pipe: [out] }));
    const c = cp.spawn('node', [`l-${leaf}.js`], { stdio: ['ignore', 'pipe', to.stdin] });
    const o = collect(c.stdout);
    c.on('close', (s) => {
      status = s;
      out = lines(o.s);
      to.stdin.end();
    });
  };
}
w(
  'cat',
  "let s = ''; process.stdin.on('data', (d) => { s += d; }); process.stdin.on('end', () => process.stdout.write(s));",
);
// Round 4: the parent writes, reads or truncates the file it gave its child, in a tick, a promise job, 'spawn'.
const WHEN = {
  tick: (f) => process.nextTick(f),
  job: (f) => Promise.resolve().then(f),
  spawn: (f, c) => c.on('spawn', f),
};
const ACT = {
  writes: (x, fd) => {
    fs.writeSync(fd, 'p1\n');
  },
  reads: (x) => read(x),
  truncates: (x) => {
    fs.truncateSync(x, 0);
  },
};
for (const act in ACT)
  for (const when in WHEN)
    for (const e of ['self', 'exit3'])
      rows[`file: the parent ${act} it in ${when}, child body-${e}`] = (done) => {
        const x = fresh();
        const fd = fs.openSync(x, 'w');
        let got;
        const c = cp.spawn('node', [`l-body-${e}.js`], { stdio: ['ignore', fd, 'ignore'] });
        WHEN[when](() => {
          got = ACT[act](x, fd);
        }, c);
        code(c, done, () => {
          fs.closeSync(fd);
          const r = read(x);
          fs.unlinkSync(x);
          return [got ?? '', r];
        });
      };
// Round 4: the parent's own `write` over `a.stdin.write`, `a.stdin` given to another child; the parent stays or
// leaves in the writer's 'spawn'. Node writes the fd: the wrapper is never called.
w(
  'reader',
  "let n = 0; process.stdin.on('data', (b) => { n += b.length; }); process.stdin.on('end', () => console.log('n' + n));",
);
w(
  'wrapping',
  `const fs = require('fs'), cp = require('child_process'), [, , writer, wrap, ends, log] = process.argv;
const say = (x) => fs.appendFileSync(log, x + '|'), a = cp.spawn('node', ['reader.js']), write = a.stdin.write; let s = '';
a.stdout.on('data', (d) => { s += d; }); a.stdin.on('error', (e) => say('error ' + e.message));
a.stdin.write = function (...args) { say('wrapper, exiting ' + !!process._exiting); if (wrap === 'throws') throw new Error('mine'); return write.apply(this, args); };
process.on('uncaughtException', (e) => say('uncaught ' + e.message)); process.on('exit', () => say('exit'));
const b = cp.spawn('node', [writer], { stdio: ['ignore', a.stdin, 'ignore'] }); b.on('close', () => a.stdin.end()); a.on('close', () => console.log('got ' + s.trim()));
if (ends === 'leaves') b.on('spawn', () => process.exit(0));`,
);
for (const wrap of ['passes', 'throws'])
  for (const ends of ['stays', 'leaves'])
    for (const e of ['self', 'exit3'])
      rows[`stream: a wrapped stdin, wrapper ${wrap}, parent ${ends}, writer body-${e}`] = (
        done,
      ) => {
        const log = fresh();
        fs.writeFileSync(log, '');
        cp.execFile('node', ['wrapping.js', `l-body-${e}.js`, wrap, ends, log], (err, out) =>
          setTimeout(
            () => {
              const l = fs.readFileSync(log, 'utf8');
              fs.unlinkSync(log);
              done({ main: [lines(out), l] });
            },
            ends === 'leaves' ? 60 : 2,
          ),
        );
      };
// What the parent gives a child that has printed (round 1): stdin at once after `spawn`, written and ended or left
// open, and an IPC message.
for (const n of [300000, 400000]) {
  w(
    `in-${n}`,
    `console.log('o1'); let n = 0; process.stdin.on('data', (b) => { n += b.length; if (n === ${n}) { console.log('n' + n); process.exit(0); } }); process.stdin.on('end', () => console.log('n' + n));`,
  );
  for (const given of ['end', 'open'])
    rows[`channel: stdin ${n} at once, ${given}`] = (done) => {
      const c = cp.spawn('node', [`in-${n}.js`]);
      const o = collect(c.stdout);
      c.stdin.on('error', () => {});
      c.stdin.write(Buffer.alloc(n, 'z'));
      if (given === 'end') c.stdin.end();
      code(
        c,
        done,
        () => [nLine(o.s)],
        () => [lines(o.s)],
      );
    };
  rows[`channel: stdin ${n} piped at once`] = (done) => {
    const c = cp.spawn('node', [`in-${n}.js`]);
    const o = collect(c.stdout);
    Readable.from(
      (function* () {
        for (let i = 0; i < n; i += 65536) yield Buffer.alloc(Math.min(65536, n - i), 'z');
      })(),
      { objectMode: false },
    ).pipe(c.stdin);
    code(
      c,
      done,
      () => [nLine(o.s)],
      () => [lines(o.s)],
    );
  };
  w(
    `ipc-${n}`,
    "console.log('o1'); process.on('message', (m) => { console.log('n' + m.length); process.disconnect(); });",
  );
  rows[`channel: IPC ${n} at once`] = (done) => {
    const c = cp.fork(`./ipc-${n}.js`, [], { silent: true });
    const o = collect(c.stdout);
    c.send('z'.repeat(n));
    code(
      c,
      done,
      () => [nLine(o.s)],
      () => [lines(o.s)],
    );
  };
}
(async () => {
  for (const [row, run] of Object.entries(rows)) {
    if (!ONLY.test(row)) continue;
    const seen = {};
    for (let i = 0; i < RUNS; i++) {
      const a = JSON.stringify(
        await Promise.race([
          new Promise(run),
          new Promise((ok) => setTimeout(() => ok('STUCK'), 20000).unref()),
        ]),
      );
      seen[a] = (seen[a] ?? 0) + 1;
    }
    console.log(`ROW ${JSON.stringify([row, JSON.stringify(seen)])}`);
  }
  for (const row of ROOT) {
    if (!ONLY.test(row)) continue;
    const leaf = row.split(', ')[1];
    for (let i = 0; i < RUNS; i++) {
      process.stdout.write(`[[${row}|`);
      const status = await new Promise((ok) =>
        cp
          .spawn('node', [`l-${leaf}.js`], { stdio: ['ignore', 'inherit', 'ignore'] })
          .on('close', ok),
      );
      process.stdout.write(`|${status}]]\n`);
    }
  }
  process.stdout.write('\nEND\n');
})();
