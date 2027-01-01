import { registerHooks } from 'node:module';
// Does one call near the end of the stack stop the saving for the rest of the session? TREE=<checkout> node session.mjs <cold|seeded> <files|replica> <call> <runs before>
// After the call, with the stack free: `/later1`, flush, `/later2`, flush; then the disk. dead: neither later write is on the disk. flushDead: they are (or not), and flush() never answers.
import { SLOTS, TREE, gate, load, near, perFile, replica, turns } from './lib.mjs';
registerHooks({
  resolve(s, c, next) {
    const f = next(s, c);
    const k = /\?copy=\d+$/.exec(c.parentURL ?? '');
    return k && f.url.startsWith('file:') && !f.url.includes('?') ? { ...f, url: f.url + k[0] } : f;
  },
});
process.on('unhandledRejection', () => {});
process.on('uncaughtException', (e) => {
  if (!/stack size|settleOp/.test(String(e))) {
    console.error(e);
    process.exit(1);
  }
});
const [state, layout, name, warm] = process.argv.slice(2);
const bytes = new Uint8Array([7]);
const CALLS = {
  write: (f) => f.writeFileSync('/d/x', bytes),
  overwrite: (f) => f.writeFileSync('/d/f', new Uint8Array([8, 8])),
  mkdir: (f) => f.mkdirSync('/d/m'),
  rmfile: (f) => f.rmSync('/d/f'),
  rmtree: (f) => f.rmSync('/d', { recursive: true }),
  renamefile: (f) => f.renameSync('/d/f', '/d/g'),
  renamedir: (f) => f.renameSync('/d', '/e'),
  chmod: (f) => f.chmodSync('/d/f', 0o600),
  utimes: (f) => f.utimes('/d/f', 1000, 2000),
  symlink: (f) => f.symlinkSync('/d/f', '/d/l'),
  flush: (f) => {
    f.writeFileSync('/q', bytes);
    G.p = f.flush();
    G.p.catch(() => {});
  },
  fence: (f) => {
    f.writeFileSync('/q', bytes);
    G.p = f.fence();
    G.p.catch(() => {});
  },
  first: (f) => f.writeFileSync('/x', bytes),
  firstdir: (f) => f.mkdirSync('/x'),
};
const G = {};
let current;
const call = () => CALLS[name](current);
const noop = { writeFileSync() {}, mkdirSync() {} };
if (state === 'cold') {
  current = noop;
  call();
}
const guard = async (p, ms) => {
  let v;
  p.then(
    (g) => {
      v = g ?? true;
    },
    () => {
      v = 'rejects';
    },
  );
  await turns(20);
  for (const end = performance.now() + ms; performance.now() < end && v === undefined; )
    await turns(1);
  return v;
};
const store = state === 'cold' ? undefined : await load();
const make = async (n) => {
  const s = state === 'cold' ? await load(TREE, `?copy=${n}`) : store;
  const { pass } = gate();
  const x = layout === 'files' ? perFile(s, pass) : await replica(s, pass);
  if (state !== 'cold') {
    x.fs.mkdirSync('/d');
    x.fs.writeFileSync('/d/f', bytes);
    await x.fs.flush();
  }
  current = x.fs;
  return x;
};
if (state !== 'cold')
  for (let n = 0; n < Number(warm); n += 1) {
    const x = await make(0);
    call();
    await x.fs.flush();
  }
const c = {
  trials: 0,
  threw: 0,
  deadReturned: 0,
  deadThrew: 0,
  flushDeadReturned: 0,
  flushDeadThrew: 0,
  ownLostSilently: 0,
};
const at = [];
const trial = async (h, slots) => {
  const x = await make(c.trials + 1);
  const e = near(h, slots, call);
  c.trials += 1;
  if (e) c.threw += 1;
  const who = e ? 'Threw' : 'Returned';
  const r0 = await guard(x.fs.flush(), 60);
  const mem = x.inMemory();
  const disk0 = await x.onDisk();
  let own = false;
  for (const k of new Set([...mem.keys(), ...disk0.keys()])) own ||= mem.get(k) !== disk0.get(k);
  if (own && r0 && r0 !== 'rejects' && r0.total === 0) c.ownLostSilently += 1;
  let ok = false;
  let answered = true;
  for (const p of ['/later1', '/later2']) {
    try {
      x.fs.writeFileSync(p, bytes);
    } catch {}
    const r = await guard(x.fs.flush(), 60);
    answered = r !== undefined;
    ok = (await x.onDisk()).has(p);
  }
  if (!ok) {
    c[`dead${who}`] += 1;
    if (at.length < 400) at.push(`${h}/${slots.length}${e ? '' : 'R'}`);
  } else if (!answered) c[`flushDead${who}`] += 1;
};
if (state === 'cold') for (let h = 1; h < 700; h += 1) await trial(h, []);
else for (let h = 1; h < 62; h += 1) for (const s of SLOTS) await trial(h, s);
console.log(
  JSON.stringify({
    tree: TREE.split('/').filter(Boolean).at(-1),
    state,
    layout,
    name,
    warm: Number(warm),
    ...c,
  }),
);
if (process.env.AT) console.log(at.join(' '));
process.exit(0);
