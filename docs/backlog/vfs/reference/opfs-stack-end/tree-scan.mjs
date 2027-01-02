// A sync fs call near the end of the stack, its RangeError caught: is the tree in memory whole, and what of it reaches the disk later?
// TREE=<checkout> node tree-scan.mjs <files|replica|memory> <warm|cold> [out.json]         every operation x every height x every follow-up, a process a case
// TREE=<checkout> node ... tree-scan.mjs case <layout> <heat> <operation> <follow-up>     one case, a line of JSON
// FROM, TO: other heights than these:
//   warm: 61 heights x 17 one-slot steps after 60 runs at the bottom; cold: 1..699, a fresh copy of the code each.
// After the error, by the maps of the store themselves (no disk): broken = an invariant fails that holds after the same call with the stack free
// (rmSync('/') leaves its names listed then too: opfs-sync-rm-root-leaves-listed-orphans); partial = whole, but neither as before the call nor as after it.
// Then a follow-up with the stack free, flush twice, and the disk as a reopen has it:
//   lost: in memory, not on the disk; stays: on the disk, not in memory; erased: was on the disk and right after the first flush, still in memory, gone from
//   the disk after the follow-up. Silent: in no failure of flush(). Trials with an op without its executor are left out (E07).
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { promisify } from 'node:util';
import { SLOTS, TREE, answer, load, near, perFile, replica } from './lib.mjs';
registerHooks({
  resolve(s, c, next) {
    const f = next(s, c);
    const k = /\?copy=\w+$/.exec(c.parentURL ?? '');
    return k && f.url.startsWith('file:') && !f.url.includes('?') ? { ...f, url: f.url + k[0] } : f;
  },
});
const b = (...n) => new Uint8Array(n);
const OPS = {
  write: (f) => f.writeFileSync('/d/x', b(7)),
  overwrite: (f) => f.writeFileSync('/d/f', b(8, 8)),
  writerange: (f) => f.writeFileRangeSync('/d/f', b(9, 9, 9), 2),
  mkdir: (f) => f.mkdirSync('/d/m', {}),
  mkdirp: (f) => f.mkdirSync('/d/m/n/o', { recursive: true }),
  rmfile: (f) => f.rmSync('/d/f', {}),
  rmtree: (f) => f.rmSync('/d', { recursive: true }),
  rmroot: (f) => f.rmSync('/', { recursive: true }),
  renamefile: (f) => f.renameSync('/d/f', '/d/r'),
  renameover: (f) => f.renameSync('/d/f', '/d/g'),
  renamedir: (f) => f.renameSync('/d', '/q'),
  renamedirover: (f) => f.renameSync('/d', '/e'),
  copyfile: (f) => f.copyFileSync('/d/f', '/d/c'),
  cptree: (f) => f.cpSync('/d', '/q', { recursive: true }),
  writealone: (f) => f.writeFileSync('/e/x', b(7)),
  mkdiralone: (f) => f.mkdirSync('/e/m', {}),
  chmod: (f) => f.chmodSync('/d/f', 0o600),
  utimes: (f) => f.utimes('/d/f', 1000, 2000),
  symlink: (f) => f.symlinkSync('/d/f', '/d/l'),
};
const quiet = (call) => {
  try {
    call();
  } catch {}
};
const DIRS = ['/d/m', '/d', '/q', '/e'];
const NEXT = {
  nothing: () => {},
  retry: (f, op) => quiet(() => op(f)),
  renameover: (f) => {
    for (const d of DIRS) {
      quiet(() => f.mkdirSync('/z', {}));
      quiet(() => f.renameSync('/z', d));
    }
  },
  // the program tries again and it returns; that is saved; then an empty directory is moved over
  'retry+renameover': (f) => NEXT.renameover(f),
  rmtree: (f) => {
    for (const d of ['/d', '/q']) quiet(() => f.rmSync(d, { recursive: true }));
  },
  recreate: (f) => {
    quiet(() => f.rmSync('/d', { recursive: true }));
    quiet(() => f.mkdirSync('/d', {}));
    quiet(() => f.writeFileSync('/d/new', b(5)));
  },
};
/** The store's own maps: each path, and what is wrong between them. */
function treeOf(fs, layout) {
  if (layout === 'memory') {
    const out = new Map();
    const walk = (at) => {
      for (const e of fs.readdirSync(at || '/')) {
        const p = `${at}/${e.name}`;
        if (e.isDirectory) {
          out.set(p, 'dir');
          walk(p);
        } else
          out.set(
            p,
            e.isSymbolicLink
              ? `link ${fs.readlinkSync(p)}`
              : `${fs.statSync(p).mode} ${fs.readFileBytesSync(p)}`,
          );
      }
    };
    walk('');
    return { tree: out, wrong: [] };
  }
  const tree = new Map();
  const wrong = [];
  const { index, content, times } = fs;
  const up = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
  for (const [p, e] of index) {
    if (p !== '/') {
      tree.set(
        p,
        e.kind === 'dir'
          ? `dir ${e.mode}`
          : e.kind === 'link'
            ? `link ${e.target}`
            : `${e.mode} ${content.get(p) ?? 'NO BYTES'}`,
      );
      const parent = index.get(up(p));
      if (!parent) wrong.push('in the index, its directory is not');
      else if (!parent.children?.has(p.slice(p.lastIndexOf('/') + 1)))
        wrong.push('in the index, not listed by its directory');
    }
    if (e.kind === 'file' && !content.has(p)) wrong.push('a file without bytes');
    if (e.kind === 'dir') {
      let dirs = 0;
      for (const n of e.children ?? []) {
        const c = index.get(p === '/' ? `/${n}` : `${p}/${n}`);
        if (!c) wrong.push('listed by its directory, not in the index');
        else if (c.kind === 'dir') dirs++;
      }
      if ((e.subdirs ?? 0) !== dirs) wrong.push('the count of subdirectories');
    }
  }
  for (const p of content.keys()) if (index.get(p)?.kind !== 'file') wrong.push('bytes of no file');
  for (const p of times.keys()) if (!index.has(p)) wrong.push('times of no entry');
  return { tree, wrong: [...new Set(wrong)] };
}
const text = (t) => JSON.stringify([...t].sort());
async function oneCase(layout, heat, name, after) {
  process.on('unhandledRejection', () => {});
  process.on('uncaughtException', () => {});
  const op = OPS[name];
  const pass = async () => {};
  const make = async (k) => {
    let x;
    if (layout === 'memory') {
      const { MemoryFsSync } = await import(`${TREE}/packages/vfs/src/sync-mirror.ts${k}`);
      x = { fs: new MemoryFsSync() };
    } else {
      const s = await load(TREE, k);
      x = layout === 'files' ? perFile(s, pass) : await replica(s, pass);
    }
    const { fs } = x;
    fs.mkdirSync('/d', {});
    fs.writeFileSync('/d/f', b(1));
    fs.writeFileSync('/d/g', b(2));
    fs.mkdirSync('/d/s', {});
    fs.writeFileSync('/d/s/h', b(3));
    fs.mkdirSync('/e', {});
    fs.writeFileSync('/k', b(4));
    if (layout !== 'memory') await fs.flush();
    return x;
  };
  const c = {
    trials: 0,
    threw: 0,
    whole: 0,
    broken: 0,
    partial: 0,
    skipped: 0,
    noAnswer: 0,
    lost: 0,
    stays: 0,
    erased: 0,
    lostFromWhole: 0,
    staysFromWhole: 0,
  };
  const wrongs = {};
  const sites = {};
  let sample;
  let current;
  const call = () => op(current);
  if (heat === 'warm')
    for (let n = 0; n < 60; n++) {
      current = (await make('?copy=warm')).fs;
      call();
      if (layout !== 'memory') await current.flush();
    }
  const twin = await make('?copy=twin');
  const before = text(treeOf(twin.fs, layout).tree);
  op(twin.fs);
  const after0 = treeOf(twin.fs, layout);
  const done = text(after0.tree);
  const own = new Set(after0.wrong);
  const FROM = Number(process.env.FROM ?? 1);
  const TO = Number(process.env.TO ?? (heat === 'warm' ? 61 : 699));
  for (let h = FROM; h <= TO; h++)
    for (const sl of heat === 'warm' ? SLOTS : [[]]) {
      const x = await make(heat === 'warm' ? '?copy=warm' : `?copy=c${h}`);
      current = x.fs;
      c.trials++;
      const e = near(h, sl, call);
      if (!(e instanceof RangeError)) {
        c.lowestReturned = Math.min(c.lowestReturned ?? 1e9, h);
        continue;
      }
      c.threw++;
      c.highestThrew = Math.max(c.highestThrew ?? 0, h);
      const { tree, wrong } = treeOf(x.fs, layout);
      const w = wrong.filter((q) => !own.has(q));
      const s = text(tree);
      const state = w.length ? 'broken' : s === before || s === done ? 'whole' : 'partial';
      c[state]++;
      if (state !== 'whole') {
        const at = String(e.stack)
          .split('\n')
          .map((l) => /at (?:(.*?) \()?.*\/src\/([\w-]+\.ts)(?:\?copy=\w+)?:(\d+)/.exec(l))
          .filter(Boolean)[0];
        const k = at ? `${at[2]}:${at[3]}` : '?';
        sites[k] = (sites[k] ?? 0) + 1;
        for (const q of w.length ? w : ['partial']) wrongs[q] = (wrongs[q] ?? 0) + 1;
      }
      if (layout === 'memory') continue;
      if ([...x.fs.scheduler.pending.values()].some((o) => o.settleOp === undefined)) {
        c.skipped++;
        continue;
      }
      const r0 = await answer(x.fs.flush(), 40);
      if (!r0) {
        c.noAnswer++;
        continue;
      }
      if (after.startsWith('retry+')) {
        quiet(() => op(x.fs));
        await answer(x.fs.flush(), 40);
      }
      const d0 = await x.onDisk();
      const m0 = x.inMemory();
      NEXT[after](x.fs, op);
      await answer(x.fs.flush(), 40);
      quiet(() => x.fs.writeFileSync('/later', b(6)));
      const r = await answer(x.fs.flush(), 40);
      if (!r) {
        c.noAnswer++;
        continue;
      }
      const d1 = await x.onDisk();
      const m1 = x.inMemory();
      const named = new Set();
      r.anyFailure?.((p) => {
        named.add(p);
        return false;
      });
      const isNamed = (p) => {
        if (named.has('/')) return true;
        for (let a = p; a; a = a.slice(0, a.lastIndexOf('/'))) if (named.has(a)) return true;
        return false;
      };
      let L = false;
      let S = false;
      let E = false;
      for (const p of new Set([...d1.keys(), ...m1.keys()])) {
        if (m1.get(p) === d1.get(p) || isNamed(p)) continue;
        if (!m1.has(p)) S = true;
        else if (d0.get(p) === m0.get(p) && m0.get(p) === m1.get(p) && !d1.has(p)) E = true;
        else L = true;
        if (!sample && E) sample = `${h}/${sl.length} ${p}`;
      }
      if (E) c.erased++;
      if (state === 'whole') {
        if (L) c.lostFromWhole++;
        if (S) c.staysFromWhole++;
      } else {
        if (L) c.lost++;
        if (S) c.stays++;
      }
    }
  console.log(JSON.stringify({ layout, heat, name, after, ...c, wrong: wrongs, sites, sample }));
  process.exit(0);
}
if (process.argv[2] === 'case') await oneCase(...process.argv.slice(3));
else {
  const [layout, heat, out] = process.argv.slice(2);
  const run = promisify(execFile);
  const jobs = Object.keys(OPS)
    .filter((n) => layout === 'replica' || n !== 'symlink')
    .flatMap((n) =>
      (layout === 'memory' ? ['nothing'] : Object.keys(NEXT)).map((a) => [layout, heat, n, a]),
    );
  const rows = [];
  const next = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift())
      try {
        rows.push(
          JSON.parse(
            (
              await run(
                process.execPath,
                [
                  '--no-warnings',
                  '--experimental-transform-types',
                  new URL(import.meta.url).pathname,
                  'case',
                  ...j,
                ],
                { maxBuffer: 1 << 26 },
              )
            ).stdout,
          ),
        );
      } catch (e) {
        console.log('broken case', j.join(' '), String(e.stderr ?? e).slice(-300));
      }
  };
  await Promise.all(Array.from({ length: 6 }, next));
  if (out) writeFileSync(out, JSON.stringify(rows));
  const total = (k) => rows.reduce((n, r) => n + r[k], 0);
  console.log(
    `## ${layout} ${heat}, heights ${process.env.FROM ?? 1}..${process.env.TO ?? (heat === 'warm' ? 61 : 699)}: ${rows.length} cases, ${total('trials')} trials, ${total('threw')} threw, ${total('trials') - total('threw')} returned; in each case at least ${Math.min(...rows.map((r) => r.threw))} threw, ${Math.min(...rows.map((r) => r.trials - r.threw))} returned`,
  );
  console.log(
    `   broken ${total('broken')}; partial ${total('partial')}; silent: lost ${total('lost') + total('lostFromWhole')}, stays ${total('stays') + total('staysFromWhole')}, erased ${total('erased')}; flush() does not answer ${total('noAnswer')} (${TREE})`,
  );
  console.log(
    'operation      threw  broken partial | after: lost / stays / erased by follow-up (silent)',
  );
  for (const n of Object.keys(OPS)) {
    const R = rows.filter((r) => r.name === n);
    if (!R.length) continue;
    const z = R.find((r) => r.after === 'nothing');
    console.log(
      n.padEnd(14),
      String(z?.threw).padStart(5),
      String(z?.broken).padStart(7),
      String(z?.partial).padStart(7),
      '|',
      R.filter((_r) => layout !== 'memory')
        .sort((p, q) => Object.keys(NEXT).indexOf(p.after) - Object.keys(NEXT).indexOf(q.after))
        .map((r) => `${r.after} ${r.lost}/${r.stays}/${r.erased}`)
        .join('  '),
      `| no answer ${z?.noAnswer}, left out ${z?.skipped}, lost from a whole tree ${z?.lostFromWhole}`,
    );
    if (z && (z.broken || z.partial))
      console.log('   ', JSON.stringify(z.wrong), JSON.stringify(z.sites));
  }
}
