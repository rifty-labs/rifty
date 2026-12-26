// The no-isolated-vm control's table: `node no-ivm-table.mjs <no-ivm.jsonl>`: per threads × pins × setting, the runs'
// RSS and glibc's free arena bytes after everything was dropped (range over repeats), wall and CPU (medians).
import { readFileSync } from 'node:fs';

const runs = readFileSync(process.argv[2], 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));
const groups = new Map();
for (const r of runs) {
  const k = `${r.threads}|${r.pins ? 'pins' : 'no pins'}|${r.tunables ? 'mmap_threshold 128 KiB' : 'glibc default'}`;
  if (!groups.has(k)) groups.set(k, []);
  groups.get(k).push(r);
}
const med = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const rng = (xs) => `${Math.round(Math.min(...xs))}–${Math.round(Math.max(...xs))}`;
console.log(
  '| threads (0 = main) | pins | setting | n | RSS after, MiB | arena free after, MiB | arenas | wall ms (med) | CPU ms (med) |',
);
console.log('|---:|---|---|---:|---|---|---:|---:|---:|');
for (const [k, rs] of [...groups].sort(
  (a, b) => Number(a[0].split('|')[0]) - Number(b[0].split('|')[0]) || a[0].localeCompare(b[0]),
)) {
  const [t, p, s] = k.split('|');
  console.log(
    `| ${t} | ${p} | ${s} | ${rs.length} | ${rng(rs.map((r) => r.after.rss))} | ${rng(rs.map((r) => r.after.free))} | ${med(rs.map((r) => r.after.narenas))} | ${med(rs.map((r) => r.wallMs))} | ${med(rs.map((r) => r.cpuMs))} |`,
  );
}
