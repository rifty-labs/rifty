// Node's column: every row once, sequentially; one JSON line per row on stdout.
// Usage: node node.mjs <tmp-root-dir>   (the dir must exist; one mkdtemp per row inside it)
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { INTERVAL, OBSERVE_MS, WHEN, applyEdit, fmt, key, rows } from './axes.mjs';

const base = process.argv[2];
if (!base || !fs.statSync(base).isDirectory()) throw new Error('need an existing tmp dir');

async function run(row) {
  const R = fs.mkdtempSync(path.join(base, 'row-'));
  const at = (p) => path.join(R, p);
  fs.mkdirSync(at('w/sub'), { recursive: true });
  fs.mkdirSync(at('out'));
  fs.writeFileSync(at('w/old'), '1');
  fs.writeFileSync(at('w/sub/old'), '1');
  fs.writeFileSync(at('out/o'), 'oooo');
  const seen = [];
  const recursive = row.target === 'dir-recursive';
  const target = at(row.watched);
  let stop = () => {};
  try {
    if (row.api === 'watch') {
      const w = fs.watch(target, { recursive }, (e, n) => seen.push(`${e} ${n}`));
      w.on('error', (e) => seen.push(`error ${e.code}`));
      stop = () => w.close();
    } else if (row.api === 'watchFile') {
      fs.watchFile(target, { interval: INTERVAL }, (c, p) => seen.push(`${fmt(p)}->${fmt(c)}`));
      stop = () => fs.unwatchFile(target);
    } else {
      const ac = new AbortController();
      (async () => {
        try {
          for await (const { eventType, filename } of fs.promises.watch(target, {
            recursive,
            signal: ac.signal,
          }))
            seen.push(`${eventType} ${filename}`);
        } catch (e) {
          if (e.name !== 'AbortError') seen.push(`throw ${e.code ?? e.name}`);
        }
      })();
      stop = () => ac.abort();
    }
  } catch (e) {
    seen.push(`throw ${e.code ?? e.name}`);
  }
  const ops = {
    write: (p, s) => fs.writeFileSync(at(p), s),
    unlink: (p) => fs.unlinkSync(at(p)),
    rename: (a, b) => fs.renameSync(at(a), at(b)),
  };
  await sleep(WHEN[row.when]);
  await applyEdit(ops, row.edit, row.entry, sleep);
  await sleep(OBSERVE_MS);
  stop();
  await sleep(20);
  fs.rmSync(R, { recursive: true, force: true });
  return seen;
}

for (const row of rows()) console.log(JSON.stringify({ key: key(row), seen: await run(row) }));
