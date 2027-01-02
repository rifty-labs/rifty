// A same-realm child records its own side effects (appends to a file, prints nothing); beside it, what a parent reads of a child that prints the same. Run a copy in an empty directory: `node own-order.js <runs> <cell-regexp>`.
// own …: the file the child wrote. read …: [what the parent read, the child's own record, taken before it prints each line].
const cp = require('node:child_process');
const fs = require('node:fs');
const RUNS = Number(process.argv[2] ?? 10);
const ONLY = new RegExp(process.argv[3] ?? '.');
const T = "process.nextTick(() => say('tick'));";
const J = "Promise.resolve().then(() => say('job'));";
const P = {
  'tick, job': T + J,
  'job, tick': J + T,
  'tick, await': `${T}(async () => { await null; say('await'); })();`,
  'tick, queueMicrotask': `${T}queueMicrotask(() => say('micro'));`,
  'two ticks, two jobs': `${T}process.nextTick(() => say('tick2'));${J}Promise.resolve().then(() => say('job2'));`,
  'in a timer: tick, job': `setTimeout(() => { ${T} ${J} }, 1);`,
  'in an immediate: tick, job': `setImmediate(() => { ${T} ${J} });`,
  'in a stat callback: tick, job': `require('fs').stat('.', () => { ${T} ${J} });`,
};
let i = 0;
const F = {};
for (const p in P) {
  F[p] = i++;
  for (const print of ['own', 'read'])
    fs.writeFileSync(
      `${print}${F[p]}.js`,
      `const fs = require('fs'), f = process.argv[2], say = (x) => { fs.appendFileSync(f, x + ' '); ${print === 'read' ? 'console.log(x);' : ''} }; say('body'); ${P[p]}`,
    );
}
fs.writeFileSync(
  'mid.js',
  "const c = require('child_process').spawn('node', process.argv.slice(2), { stdio: 'ignore' });",
);
const START = {
  spawn: (a, o) => cp.spawn('node', a, o),
  fork: (a, o) =>
    cp.fork(`./${a[0]}`, a.slice(1), {
      ...o,
      stdio: o.stdio === 'pipe' ? 'pipe' : ['ignore', 'ignore', 'ignore', 'ipc'],
    }),
  execFile: (a) => cp.execFile('node', a),
  grandchild: (a, o) => cp.spawn('node', ['mid.js', ...a], o),
};
const FROM = { job: (f) => Promise.resolve().then(f), timer: (f) => setTimeout(f, 0) };
(async () => {
  for (const kind of ['own', 'read'])
    for (const p in P)
      for (const s in START)
        for (const from in FROM) {
          if (kind === 'read' && s !== 'spawn') continue;
          const n = `${kind} [${p}] ${s} from-${from}`;
          if (!ONLY.test(n)) continue;
          const seen = {};
          for (let r = 0; r < RUNS; r++) {
            const f = `rec${Math.random()}`;
            const x = await new Promise((ok) =>
              FROM[from](() => {
                const c = START[s]([`${kind}${F[p]}.js`, f], {
                  stdio: kind === 'own' ? 'ignore' : 'pipe',
                });
                let o = '';
                if (kind === 'read')
                  c.stdout.on('data', (d) => {
                    o += d;
                  });
                c.on('close', () => {
                  const own = fs.readFileSync(f, 'utf8').trim();
                  fs.unlinkSync(f);
                  ok(JSON.stringify(kind === 'own' ? own : [o.trim().split('\n').join(' '), own]));
                });
              }),
            );
            seen[x] = (seen[x] ?? 0) + 1;
          }
          console.log(`${n} ${JSON.stringify(seen)}`);
        }
  process.stdout.write('\nEND\n');
})();
