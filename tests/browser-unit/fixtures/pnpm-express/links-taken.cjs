// The calls `links.cjs` logged since the last read, then none: the main thread's in order; the
// workers' as one line per thread (its calls in order, a run of one call as `call ×n`) → how many
// threads made it.
const fs = require('node:fs');

const log = `${__dirname}/links.log`;
const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
fs.rmSync(log, { force: true });
const threads = new Map();
for (const line of lines) {
  const [thread, form, code] = line.split(' ');
  threads.set(thread, [...(threads.get(thread) ?? []), `${form} ${code}`]);
}
const runs = (calls) =>
  calls
    .reduce((out, call) => {
      const last = out.at(-1);
      if (last?.call === call) last.n++;
      else out.push({ call, n: 1 });
      return out;
    }, [])
    .map(({ call, n }) => (n === 1 ? call : `${call} ×${n}`))
    .join(',');
const workers = {};
for (const [thread, calls] of threads) {
  if (thread === '0') continue;
  const key = runs(calls);
  workers[key] = (workers[key] ?? 0) + 1;
}
console.log(JSON.stringify({ main: threads.get('0') ?? [], workers, total: lines.length }));
