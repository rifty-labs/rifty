// Timer period and order: live Node against built copies of packages/isolate-host
// (`pnpm run build` there; for another build copy dist/ + package.json, link node_modules).
//   node measure.mjs <period|repeat|single|order> <seconds> <concurrency> name=/abs/copy...
// Rates depend on load: compare builds inside one call only. Prints the load average.
import { execFile } from 'node:child_process';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [what, seconds, concurrency, ...copies] = process.argv.slice(2);
const spin = (ms) => `const e=performance.now()+${ms};while(performance.now()<e);`;
const spins = (make, list) => Object.fromEntries(list.map((ms) => [`callback ${ms} ms`, make(ms)]));
const HELPERS =
  "const o=[],p=(x)=>o.push(x),spin=(ms)=>{const e=performance.now()+ms;while(performance.now()<e);},edge=()=>{const m=Math.trunc(performance.now());while(Math.trunc(performance.now())===m);};process.on('exit',()=>console.log(o.join(' ')));";

const sets = {
  // Average of 20 ticks, and how many `_idleStart` steps were under the period (Node: none).
  period: {
    'interval 10 ms':
      'const s=[],t0=performance.now();const h=setInterval(()=>{s.push(h._idleStart);if(s.length===21){clearInterval(h);console.log(JSON.stringify([(performance.now()-t0)/21,s.filter((x,i)=>x-s[i-1]<10).length]))}},10)',
  },
  // An 11 ms timeout cleared and re-armed by every tick of a 10 ms interval: must never run.
  repeat: spins(
    (ms) =>
      `let n=0,t;const h=setInterval(()=>{clearTimeout(t);if(++n===10){clearInterval(h);console.log('kept');return}t=setTimeout(()=>{clearInterval(h);console.log('ran')},11);${spin(ms)}},10)`,
    [0, 0.3, 0.7],
  ),
  // One 11 ms timeout that clears the interval: Node ticks once more first (prints 2).
  single: spins(
    (ms) =>
      `let n=0;const h=setInterval(()=>{if(++n===1){setTimeout(()=>{clearInterval(h);console.log(n)},11);${spin(ms)}}},10)`,
    [0, 0.3, 0.7, 1.5],
  ),
  order: Object.fromEntries(
    Object.entries({
      'same delay, same ms':
        "setTimeout(()=>p('a'),10);setTimeout(()=>p('b'),10);setTimeout(()=>p('c'),10)",
      'same delay, different ms':
        "setTimeout(()=>p('a'),10);spin(2);setTimeout(()=>p('b'),10);spin(2);setTimeout(()=>p('c'),10)",
      'same delay, across a ms edge':
        "edge();spin(.9);setTimeout(()=>p('a'),10);edge();setTimeout(()=>p('b'),10)",
      'in a timer: timeout 0, 1, immediate':
        "setTimeout(()=>{setTimeout(()=>p('t0'),0);setTimeout(()=>p('t1'),1);setImmediate(()=>p('i'))},5)",
      'in an immediate: timeout 0, immediate':
        "setImmediate(()=>{setTimeout(()=>p('t0'),0);setImmediate(()=>p('i'))})",
      'in an interval: timeout 0, immediate, next tick':
        "let n=0;const h=setInterval(()=>{p('v'+ ++n);edge();setTimeout(()=>p('t'+n),0);setImmediate(()=>p('i'+n));process.nextTick(()=>p('k'+n));if(n===4)clearInterval(h)},10)",
      'refresh moves behind its peer':
        "const a=setTimeout(()=>p('a'),15);setTimeout(()=>p('b'),15);spin(3);a.refresh()",
      'refresh inside an interval callback':
        "let n=0;const h=setInterval(()=>{p('v'+ ++n);edge();h.refresh();if(n===4)clearInterval(h)},10)",
      'callback longer than period, immediates':
        "let n=0;const h=setInterval(()=>{p('v'+ ++n);setImmediate(()=>p('i'+n));spin(12);if(n===4)clearInterval(h)},5)",
      'callback longer than period, longer timeout':
        "let n=0;const h=setInterval(()=>{p('v'+ ++n);spin(12);if(n===5)clearInterval(h)},5);setTimeout(()=>p('t'),40)",
      'nested intervals, same delay':
        "let n=0,m=0;const h=setInterval(()=>{p('o'+ ++n);if(n===1){const g=setInterval(()=>{p('n'+ ++m);if(m===3)clearInterval(g)},20)}if(n===4)clearInterval(h)},20)",
      'nested intervals, across a ms edge':
        "let n=0,m=0;const h=setInterval(()=>{p('o'+ ++n);if(n===1){const g=setInterval(()=>{p('n'+ ++m);edge();if(m===3)clearInterval(g)},20)}edge();if(n===4)clearInterval(h)},20)",
      'intervals of 10 and 25 ms':
        "let n=0;const a=setInterval(()=>{p('a');edge();if(++n===4)clearInterval(a)},10);const b=setInterval(()=>{p('b');edge();clearInterval(b)},25)",
      'timeout of the same delay armed in the callback':
        "let n=0;const h=setInterval(()=>{p('v'+ ++n);if(n===1)setTimeout(()=>p('t'),20);edge();if(n===3)clearInterval(h)},20)",
    }).map(([name, code]) => [name, HELPERS + code]),
  ),
};

const hosts = {
  node: (code) =>
    new Promise((done, fail) =>
      execFile(process.execPath, ['-e', code], { env: {} }, (error, stdout) =>
        error ? fail(error) : done(stdout.trim()),
      ),
    ),
};
for (const copy of copies) {
  const [name, path] = copy.split('=');
  const { runCode } = await import(pathToFileURL(join(path, 'dist/index.js')).href);
  hosts[name] = async (code) => {
    const { stdout, stderr, exitCode } = await runCode(code);
    if (exitCode !== 0) throw new Error(stderr);
    return stdout.trim();
  };
}

const programs = sets[what];
const jobs = Object.keys(programs).flatMap((name) => Object.keys(hosts).map((h) => [name, h]));
const seen = Object.fromEntries(
  Object.keys(programs).map((name) => [
    name,
    Object.fromEntries(Object.keys(hosts).map((host) => [host, []])),
  ]),
);
const end = Date.now() + seconds * 1000;
const load = loadavg()[0];
let next = 0;
await Promise.all(
  Array.from({ length: +concurrency }, async () => {
    while (Date.now() < end) {
      const [name, host] = jobs[next++ % jobs.length];
      const out = await hosts[host](programs[name]);
      seen[name][host].push(out);
    }
  }),
);
for (const name in programs) {
  console.log(`# ${name}`);
  for (const host in hosts) {
    const outs = seen[name][host];
    let line;
    if (what === 'period') {
      const rows = outs.map((out) => JSON.parse(out)).sort((a, b) => a[0] - b[0]);
      const short = rows.reduce((sum, row) => sum + row[1], 0);
      line = `lowest ${rows[0]?.[0].toFixed(3)} median ${rows[rows.length >> 1]?.[0].toFixed(3)}, short steps ${short} of ${rows.length * 20}`;
    } else {
      const counts = {};
      for (const out of outs) counts[out] = (counts[out] ?? 0) + 1;
      line = Object.entries(counts)
        .sort((a, b) => b[1] - a[1])
        .map(([out, n]) => `${n}x ${out}`)
        .join(' | ');
    }
    console.log(`  ${host.padEnd(8)} n=${outs.length}  ${line}`);
  }
}
console.log(`load ${load.toFixed(0)} -> ${loadavg()[0].toFixed(0)}`);
process.exit(0);
