// What a same-realm child that ends early leaves its parent × where the parent starts it from × how it ends × where the output goes. Run a copy in an empty directory: `node early-end.js <runs> <cell-regexp>`.
// Answer: [status or signal, stdout lines, stderr lines (the report as its first line), 'pipe' only: was stdout's data read by 'exit'].
const cp = require('node:child_process');
const fs = require('node:fs');
const RUNS = Number(process.argv[2] ?? 10);
const ONLY = new RegExp(process.argv[3] ?? '.');
const O = "console.log('o1'); console.error('e1');";
const K = {
  'exit body': `${O}process.exit(3);`,
  'throw body': `${O}throw new Error('boom');`,
  'SIGKILL body': `${O}process.kill(process.pid, 'SIGKILL');`,
  'exit tick': `${O}process.nextTick(() => { console.log('o2'); process.exit(3); });`,
  'throw tick': `${O}process.nextTick(() => { console.log('o2'); throw new Error('boom'); });`,
  'exit job': `${O}Promise.resolve().then(() => { console.log('o2'); process.exit(3); });`,
  'exit await': `${O}(async () => { await null; console.log('o2'); process.exit(3); })();`,
  'exit writecb': `${O}process.stdout.write('o2\\n', () => process.exit(3));`,
  'ends tick': `${O}process.nextTick(() => console.log('o2'));`,
  'ends body': O,
  'exit immediate': `${O}setImmediate(() => { console.log('o2'); process.exit(3); });`,
  'exit timer': `${O}setTimeout(() => { console.log('o2'); process.exit(3); }, 0);`,
};
const name = (k) => `k-${k.replace(' ', '-')}.js`;
for (const k in K) fs.writeFileSync(name(k), K[k]);
fs.writeFileSync(
  'reader.js',
  "let s = ''; process.stdin.on('data', (b) => { s += b; }); process.stdin.on('end', () => console.log(s.trim()));",
);
const LINES =
  "const lines = (s) => s.split('\\n').filter((l) => /^(o\\d|e\\d|(Error: )boom)$/.test(l)).map((l) => l.replace('Error: ', '')).join(' ');";
const FROM = `const FROM = { top: (f) => f(), await: (f) => { (async () => { await null; f(); })(); }, tick: (f) => process.nextTick(f), timer: (f) => setTimeout(f, 0), immediate: (f) => setImmediate(f), fs: (f) => require('fs').stat('.', f), close: (f) => require('child_process').spawn('node', ['k-exit-timer.js']).on('close', f) };`;
const SINK = `const cp = require('child_process'), fs = require('fs');
const SINK = {
  pipe: (k, ok) => { const c = cp.spawn('node', [k]); let o = '', e = '', by = 'late'; c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { e += d; }); c.on('exit', () => { by = o ? 'by exit' : 'late'; }); c.on('close', (x, s) => ok([x ?? s, lines(o), lines(e), o ? by : 'none'])); },
  fork: (k, ok) => { const c = cp.fork('./' + k, [], { silent: true }); let o = '', e = '', by = 'late'; c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { e += d; }); c.on('exit', () => { by = o ? 'by exit' : 'late'; }); c.on('close', (x, s) => ok([x ?? s, lines(o), lines(e), o ? by : 'none'])); },
  execFile: (k, ok) => cp.execFile('node', [k], (err, o, e) => ok([err ? err.code ?? err.signal : 0, lines(o), lines(e)])),
  file: (k, ok) => { const n = 'f' + Math.random(), fd = fs.openSync(n, 'w'); cp.spawn('node', [k], { stdio: ['ignore', fd, 'ignore'] }).on('close', (x, s) => { fs.closeSync(fd); const t = fs.readFileSync(n, 'utf8'); fs.unlinkSync(n); ok([x ?? s, lines(t)]); }); },
  stdin: (k, ok) => { const r = cp.spawn('node', ['reader.js']); let o = '', code; r.stdout.on('data', (d) => { o += d; }); r.on('close', () => ok([code, lines(o)])); cp.spawn('node', [k], { stdio: ['ignore', r.stdin, 'ignore'] }).on('close', (x, s) => { code = x ?? s; r.stdin.end(); }); },
};`;
// 'inherit' and a program's own top level: a nested parent's.
fs.writeFileSync(
  'mid.js',
  `${LINES + FROM + SINK}const [, , from, sink, k] = process.argv; FROM[from](() => { if (sink === 'inherit') cp.spawn('node', [k], { stdio: 'inherit' }).on('close', (x, s) => setTimeout(() => console.log('#' + (x ?? s)), 2)); else SINK[sink](k, (v) => setTimeout(() => console.log('=' + JSON.stringify(v)), 2)); });`,
);
const [lines, from, sinks] = new Function(
  'require',
  `${LINES + FROM + SINK} return [lines, FROM, SINK];`,
)(require);
const ask = {
  root: (f, s, k, ok) => from[f](() => sinks[s](k, ok)),
  nested: (f, s, k, ok) =>
    cp.execFile('node', ['mid.js', f, s, k], (_err, o, e) => {
      const m = /^=(.*)$/m.exec(o);
      ok(m ? JSON.parse(m[1]) : [/^#(.*)$/m.exec(o)?.[1], lines(o), lines(e)]);
    }),
};
(async () => {
  for (const who of ['root', 'nested'])
    for (const s of ['pipe', 'fork', 'execFile', 'file', 'stdin', 'inherit'])
      for (const f in from)
        for (const k in K) {
          if (
            (who === 'root' && (s === 'inherit' || f === 'top')) ||
            (who === 'nested' && f !== 'top' && s !== 'inherit')
          )
            continue;
          const n = `${who} ${s} from-${f} [${k}]`;
          if (!ONLY.test(n)) continue;
          const seen = {};
          for (let r = 0; r < RUNS; r++) {
            const x = await new Promise((ok) => {
              const t = setTimeout(() => ok('HANG'), 4000);
              ask[who](f, s, name(k), (v) => {
                clearTimeout(t);
                ok(v);
              });
            });
            seen[JSON.stringify(x)] = (seen[JSON.stringify(x)] ?? 0) + 1;
          }
          console.log(`${n} ${JSON.stringify(seen)}`);
        }
  process.stdout.write('\nEND\n');
})();
