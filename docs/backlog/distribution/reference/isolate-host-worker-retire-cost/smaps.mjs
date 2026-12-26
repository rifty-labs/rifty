// A process's resident memory by mapping kind, from /proc/<pid>/smaps (Rss, bytes):
//   heap     `[heap]`: glibc's main arena (brk)
//   arena64  anonymous rw mappings starting on a 64 MiB boundary: glibc's thread arenas (HEAP_MAX_SIZE)
//   anon     every other anonymous mapping: V8's pages (worker's and isolates'), malloc's own mmaps
//            (chunks ≥ the mmap threshold), thread stacks — not split by smaps; `mi.hblkhd` gives malloc's part
//   file     file-backed (node binary, libraries, isolated-vm's .node)
//   other    [stack], [vvar], [vdso], …
import { readFileSync } from 'node:fs';

export function smapsKinds(pid) {
  const text = readFileSync(`/proc/${pid}/smaps`, 'utf8');
  const kinds = { heap: 0, arena64: 0, anon: 0, file: 0, other: 0 };
  let kind = 'other';
  for (const line of text.split('\n')) {
    const head = /^([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ \S+ (\d+)\s*(.*)$/.exec(line);
    if (head) {
      const start = BigInt(`0x${head[1]}`);
      const path = head[5];
      if (path === '[heap]') kind = 'heap';
      else if (path.startsWith('[')) kind = 'other';
      else if (path !== '') kind = 'file';
      else if (head[3].startsWith('rw') && start % (64n << 20n) === 0n) kind = 'arena64';
      else kind = 'anon';
      continue;
    }
    const rss = /^Rss:\s+(\d+) kB/.exec(line);
    if (rss) kinds[kind] += Number(rss[1]) * 1024;
  }
  return kinds;
}

if (process.argv[1]?.endsWith('smaps.mjs'))
  console.log(smapsKinds(Number(process.argv[2] ?? process.pid)));
