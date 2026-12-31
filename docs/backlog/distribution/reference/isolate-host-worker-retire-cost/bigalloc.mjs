// Who makes the worker's allocations of ≥ 128 KiB: `node bigalloc.mjs <block dir> [--sigs 25]` over the
// `plog/<pid>.txt` lines `bigalloc.c` wrote. Node frames resolve by the binary's symbol table (`addr2line`; the binary
// is not PIE, base 0x400000); isolated-vm's prebuild is stripped: its frames carry the nearest exported symbol only.
// Classes (first 10 frames; isolated-vm's own allocator tail-calls calloc, so it leaves no frame):
//   ArrayBuffer, copied in by isolated-vm  V8's `BackingStore::Allocate` under an isolated-vm frame (`ExternalCopy…CopyInto`)
//   ArrayBuffer, the worker's JS           … under `node::NodeArrayBufferAllocator` (template bytes, stdin, codec)
//   ArrayBuffer, guest code                … under neither: an isolate's JS made it (zip output, Buffer)
//   isolated-vm, other                     an isolated-vm frame in the first three (string copies, cached data, tasks)
//   V8 / Node internal                     the rest: JSON, string table, parser, compiler zones, deserializer, fs
// Bytes split by size band: 128 KiB–32 MiB is what glibc's raised threshold puts in arenas; above 32 MiB is always mmapped.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const nSigs = Number(process.argv[process.argv.indexOf('--sigs') + 1] || 25);
const NODE = process.execPath;
const lines = [];
for (const f of readdirSync(join(dir, 'plog')).filter((f) => f.endsWith('.txt')))
  for (const l of readFileSync(join(dir, 'plog', f), 'utf8').split('\n'))
    if (l) lines.push({ pid: f.split('.')[0], l });
const { record } = JSON.parse(readFileSync(join(dir, 'calls.json'), 'utf8'));
const bad = record.filter((r) => !r.ok).length;
if (lines.length === 0 || bad > 0)
  throw new Error(`${dir}: ${lines.length} allocations logged, ${bad} calls not ok`);
const parsed = lines.map(({ pid, l }) => {
  const [head, ...frames] = l.split(' | ');
  const [bytes, fn, tid, ...name] = head.split(' ');
  return {
    pid,
    bytes: Number(bytes),
    fn,
    tid: `${pid}/${tid}`,
    thread: name.join(' '),
    frames: frames.map((x) => x.trim()),
  };
});
// Resolve node!?+0x… and demangle every symbol, in two batches.
const nodeAddrs = new Set();
const syms = new Set();
for (const p of parsed)
  for (const fr of p.frames) {
    const m = /^node!\?\+0x([0-9a-f]+)$/.exec(fr);
    if (m) nodeAddrs.add((BigInt(`0x${m[1]}`) + 0x400000n).toString(16));
    const s = /^[^!]+!([^?][^+]*)\+0x/.exec(fr);
    if (s) syms.add(s[1]);
  }
const addrList = [...nodeAddrs];
const addrName = new Map();
for (let i = 0; i < addrList.length; i += 2000) {
  const chunk = addrList.slice(i, i + 2000);
  const outp = execFileSync('addr2line', ['-f', '-C', '-e', NODE, ...chunk.map((a) => `0x${a}`)], {
    maxBuffer: 1 << 28,
  })
    .toString()
    .split('\n');
  chunk.forEach((a, k) => addrName.set(a, outp[2 * k]));
}
const symList = [...syms];
const demangled = new Map();
if (symList.length) {
  const outp = execFileSync('c++filt', { input: symList.join('\n'), maxBuffer: 1 << 28 })
    .toString()
    .split('\n');
  symList.forEach((s, k) => demangled.set(s, outp[k]));
}
const short = (s) =>
  s
    .replace(/\(.*$/, '')
    .replace(/<[^<>]*(<[^<>]*>[^<>]*)*>/g, '<>')
    .slice(0, 90);
const resolve = (fr) => {
  const m = /^node!\?\+0x([0-9a-f]+)$/.exec(fr);
  if (m)
    return {
      mod: 'node',
      name: short(addrName.get((BigInt(`0x${m[1]}`) + 0x400000n).toString(16)) ?? '?'),
    };
  const [mod, rest = ''] = fr.split('!');
  const s = /^([^?][^+]*)\+0x/.exec(rest);
  const name = s ? short(demangled.get(s[1]) ?? s[1]) : rest;
  return { mod: mod.startsWith('isolated-vm') ? 'ivm' : mod, name };
};
const classes = {};
const sigs = {};
const threads = {};
for (const p of parsed) {
  const fr = p.frames
    .map(resolve)
    .filter((f) => f.mod !== 'libstdc++.so.6' && f.mod !== 'libc.so.6');
  const top = fr.slice(0, 10);
  const backing = top.findIndex((f) =>
    /BackingStore::Allocate|AllocateExternalBackingStore/.test(f.name),
  );
  const ivmAt = top.findIndex((f) => f.mod === 'ivm');
  let cls;
  let sub = '';
  if (backing !== -1 && top.some((f) => /NodeArrayBufferAllocator/.test(f.name)))
    cls = 'ArrayBuffer, the worker JS';
  else if (backing !== -1 && ivmAt > backing) {
    cls = 'ArrayBuffer, copied in by isolated-vm';
    sub = top[ivmAt].name;
  } else if (backing !== -1) cls = 'ArrayBuffer, guest code';
  else if (ivmAt !== -1 && ivmAt <= 2) {
    cls = 'isolated-vm, other';
    sub = top[ivmAt].name;
  } else cls = 'V8 / Node internal';
  const band = p.bytes > 32 * 1024 * 1024 ? 'big' : 'mid';
  classes[cls] ??= { n: 0, bytes: 0, mid: 0, big: 0, tids: new Set(), sub: {} };
  const c = classes[cls];
  c.n++;
  c.bytes += p.bytes;
  c[band] += p.bytes;
  if (band === 'mid') c.tids.add(p.tid);
  if (sub) {
    c.sub[sub] ??= { n: 0, bytes: 0, mid: 0 };
    c.sub[sub].n++;
    c.sub[sub].bytes += p.bytes;
    if (band === 'mid') c.sub[sub].mid += p.bytes;
  }
  const key = `${cls} :: ${fr
    .slice(0, 5)
    .map((f) => `${f.mod}:${f.name}`)
    .join(' < ')}`;
  sigs[key] ??= { n: 0, bytes: 0 };
  sigs[key].n++;
  sigs[key].bytes += p.bytes;
  const t = `${p.thread.replace(/\d+$/, 'N')} / ${cls}`;
  threads[t] ??= { n: 0, bytes: 0 };
  threads[t].n++;
  threads[t].bytes += p.bytes;
}
const MiB = 1024 * 1024;
const total = parsed.reduce((a, p) => a + p.bytes, 0);
const calls = record.length;
console.log(
  `${dir.split('/').pop()}: ${parsed.length} allocations ≥ 128 KiB, ${(total / MiB).toFixed(0)} MiB, ${calls} calls`,
);
const mid = parsed.filter((p) => p.bytes <= 32 * MiB).reduce((a, p) => a + p.bytes, 0);
const allTids = new Set(parsed.filter((p) => p.bytes <= 32 * MiB).map((p) => p.tid));
console.log(
  `128 KiB–32 MiB: ${(mid / MiB).toFixed(0)} MiB over ${allTids.size} threads; above 32 MiB: ${((total - mid) / MiB).toFixed(0)} MiB`,
);
console.log(
  '| class | allocations | MiB, all | MiB, 128 KiB–32 MiB | share of 128 KiB–32 MiB | per call MiB (128 KiB–32 MiB) | threads making them |',
);
console.log('|---|---:|---:|---:|---:|---:|---:|');
for (const [k, c] of Object.entries(classes).sort((a, b) => b[1].mid - a[1].mid)) {
  console.log(
    `| ${k} | ${c.n} | ${(c.bytes / MiB).toFixed(0)} | ${(c.mid / MiB).toFixed(0)} | ${((100 * c.mid) / mid).toFixed(1)} % | ${(c.mid / MiB / calls).toFixed(2)} | ${c.tids.size} |`,
  );
  for (const [s, x] of Object.entries(c.sub)
    .sort((a, b) => b[1].mid - a[1].mid)
    .slice(0, 4))
    console.log(
      `| … ${s} | ${x.n} | ${(x.bytes / MiB).toFixed(0)} | ${(x.mid / MiB).toFixed(0)} | ${((100 * x.mid) / mid).toFixed(1)} % | | |`,
    );
}
console.log('\nBy thread (name, digits → N):');
for (const [k, c] of Object.entries(threads)
  .sort((a, b) => b[1].bytes - a[1].bytes)
  .slice(0, 12))
  console.log(`- ${k}: ${c.n}, ${(c.bytes / MiB).toFixed(0)} MiB`);
console.log(`\nTop ${nSigs} call sites (first 5 frames):`);
for (const [k, c] of Object.entries(sigs)
  .sort((a, b) => b[1].bytes - a[1].bytes)
  .slice(0, nSigs))
  console.log(`- ${c.n} × ${(c.bytes / MiB).toFixed(0)} MiB  ${k}`);
