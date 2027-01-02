// What of a random program near the end of the stack is on the disk, two checkouts side by side. The replica, code not run yet.
// BASE=<checkout of main> TREE=<another> node disk-programs.mjs                   all: 360 seeds x 4, a process each, eight at a time, and the sums (two minutes)
// TREE=<checkout> node --predictable --experimental-transform-types disk-programs.mjs <seed> <calls|barriers> <empty|image>     one program, a line of JSON; the same bytes each time
//   calls: 60 calls (write, mkdir, rm, rename, chmod) at random heights; barriers: flush(), fence() and the end of a hold() among them, at such
//   heights too. In 3 programs of 10 the disk refuses for a while. image: the disk holds an image already (by another copy of the code). A manual clock.
// Then, the stack free: flush, `/later`, flush. saved: memory and disk agree on the path; lost: they do not, `named` by a failure or silent; why: which
// call lost it: `own` (the drain never took the change of that call), `queued and lost` (it did), `window op` (it did; its save's promise got no executor).
import { execFile } from 'node:child_process';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { TREE, load, near, replica, turns } from './lib.mjs';

registerHooks({
  resolve(s, c, next) {
    const f = next(s, c);
    const k = /\?copy=\w+$/.exec(c.parentURL ?? '');
    return k && f.url.startsWith('file:') && !f.url.includes('?') ? { ...f, url: f.url + k[0] } : f;
  },
});

const text = (x) => JSON.stringify(x);
const content = (saved) => saved.filter((entry) => !entry.endsWith('=absent'));
const whose = (silent) =>
  silent.some((l) => !l.why.startsWith('own'))
    ? 'a change that the drain had taken'
    : silent.every((l) => l.why.endsWith('threw'))
      ? 'only changes of the calls that threw'
      : 'a change of a call that returned';
async function all() {
  const run = promisify(execFile);
  const flags = [
    '--predictable',
    '--no-warnings',
    '--experimental-transform-types',
    fileURLToPath(import.meta.url),
  ];
  const at = async (tree, job) =>
    JSON.parse(
      (
        await run(process.execPath, [...flags, ...job], {
          env: { ...process.env, TREE: tree },
          maxBuffer: 1 << 26,
        })
      ).stdout,
    );
  const seeds = [1000, 2000, 3000]
    .flatMap((from) => Array.from({ length: 60 }, (_, n) => from + n))
    .concat(Array.from({ length: 180 }, (_, n) => 4000 + n));
  const total = {};
  for (const kind of ['calls', 'barriers'])
    for (const disk of ['empty', 'image']) {
      const c = {};
      const why = {};
      const jobs = [...seeds];
      const add = (to, key, by = 1) => {
        to[key] = (to[key] ?? 0) + by;
      };
      const next = async () => {
        for (let seed = jobs.shift(); seed !== undefined; seed = jobs.shift()) {
          const job = [String(seed), kind, disk];
          const main = await at(process.env.BASE, job);
          const head = await at(TREE, job);
          add(c, 'programs');
          add(c, 'with a window op: main', Number(main.window > 0));
          add(c, 'with a window op: head', Number(head.window > 0));
          if (!main.window && !head.window) {
            const same =
              text([main.trace, main.first, main.end]) === text([head.trace, head.first, head.end]);
            add(c, same ? 'no window op, all the same' : 'no window op, DIFFERENT');
            if (!same) console.log(`  seed ${seed} ${kind} ${disk}: DIFFERENT, no window op`);
          }
          const gone = ['first', 'end'].flatMap((w) =>
            main[w].saved
              .filter((entry) => !head[w].saved.includes(entry))
              .map((entry) => [w, entry]),
          );
          add(
            c,
            'content on the disk of main, not saved by head',
            Number(gone.some(([, entry]) => !entry.endsWith('=absent'))),
          );
          // A path gone from memory and not on the disk of main, that head still has: was its removal saved there, or the file never?
          for (const [w, entry] of gone)
            if (entry.endsWith('=absent')) {
              const path = entry.slice(0, -7);
              const lost = head[w].lost.find((l) => l.p === path);
              add(
                c,
                !main.everOnDisk.includes(path) && lost?.named
                  ? `a removed file never on the disk of main; on that of head, its removal refused and named: ${w} flush`
                  : `removal on the disk of main, not of head: ${w} flush`,
              );
              console.log(`  seed ${seed} ${kind} ${disk}, ${w} flush: ${path}`);
            }
          add(
            c,
            'content on the disk of head, not saved by main',
            Number(content(head.end.saved).some((entry) => !main.end.saved.includes(entry))),
          );
          for (const [side, x] of [
            ['main', main],
            ['head', head],
          ]) {
            add(
              c,
              `flush() does not answer at the end: ${side}`,
              Number(x.end.flush === 'no answer'),
            );
            // Of an answer, a failure or none: what is lost and not named in it.
            const silent = ['clean', 'named'].includes(x.end.flush)
              ? x.end.lost.filter((l) => !l.named)
              : [];
            add(
              c,
              `flush() 0 failures, a change lost: ${side}`,
              Number(silent.length > 0 && x.end.flush === 'clean'),
            );
            add(
              c,
              `flush() names a failure, another change lost: ${side}`,
              Number(silent.length > 0 && x.end.flush === 'named'),
            );
            if (silent.length > 0)
              add(
                why,
                `${side}, ${x.end.flush === 'clean' ? '0 failures' : 'another named'}: ${whose(silent)}`,
              );
            if (silent.some((l) => !l.threw))
              add(
                why,
                `${side}, ${x.window > 0 ? 'with' : 'no'} window op: a call returned, its change is lost, flush() does not say so`,
              );
            if (side === 'head' && silent.length > 0) {
              add(
                c,
                'of those of head, a path that main did save',
                Number(silent.some((l) => !main.end.lost.some((m) => m.p === l.p))),
              );
              add(
                c,
                'of those of head, content that main has saved and head not',
                Number(content(main.end.saved).some((entry) => !head.end.saved.includes(entry))),
              );
              // The same program on main: silent of the same change, or stopped, or it named or saved one of them.
              const there = (l) => main.end.lost.find((m) => m.p === l.p);
              const quiet = silent.filter((l) => !l.threw);
              const on =
                main.end.flush === 'no answer'
                  ? `main had stopped, its first flush(): ${main.first.flush}; ${quiet.length > 0 ? 'NOT EACH of these calls threw a RangeError' : 'each of these calls threw a RangeError'}`
                  : silent.every((l) => there(l) && !there(l).named)
                    ? 'main silent of the same'
                    : 'main NAMED OR SAVED one of them';
              add(why, `head, ${x.end.flush === 'clean' ? '0 failures' : 'another named'}; ${on}`);
              if (on.includes('NOT EACH') || on.includes('NAMED OR'))
                console.log(
                  `  seed ${seed} ${kind} ${disk}, flush() ${x.end.flush}, ${on}: ${text(quiet.length > 0 ? quiet : silent)}`,
                );
            }
          }
          add(
            c,
            'flush() does not answer: head, and main answers',
            Number(head.end.flush === 'no answer' && main.end.flush !== 'no answer'),
          );
        }
      };
      await Promise.all(Array.from({ length: 8 }, next));
      console.log(`## ${kind}, ${disk}`);
      for (const [key, n] of Object.entries({ ...c, ...why })) {
        console.log(`${String(n).padStart(5)} ${key}`);
        add(total, key, n);
      }
    }
  console.log(`## all four, ${process.env.BASE} -> ${TREE}`);
  for (const [key, n] of Object.entries(total)) console.log(`${String(n).padStart(5)} ${key}`);
}
async function program(seed, kind, disk0) {
  process.on('unhandledRejection', () => {});
  process.on('uncaughtException', () => {});
  const rnd = (from) => {
    let state = from;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
  };
  const r = rnd(seed);
  Date.now = () => 1_000_000;
  let now = 0;
  let last = 0;
  const armed = new Map();
  const timers = {
    now: () => now,
    setTimeout: (run, ms) => {
      armed.set(++last, { at: now + ms, run });
      return last;
    },
    clearTimeout: (k) => void armed.delete(k),
  };
  const tick = async (ms) => {
    now += ms;
    for (const [k, a] of [...armed]) if (a.at <= now && armed.delete(k)) a.run();
    await turns(6);
  };
  const files = new Map();
  if (disk0 === 'image') {
    const x = await replica(await load(TREE, '?copy=pre'), async () => {}, undefined, files);
    for (let n = 0; n < 6; n++) x.fs.writeFileSync(`/p${n}`, new Uint8Array([200]));
    await x.fs.flush();
    x.fs.writeFileSync('/s', new Uint8Array([1]));
    await x.fs.flush();
    await turns(10);
  }
  let refusing = false;
  const pass = async () => {
    if (refusing) throw new DOMException('refused', 'QuotaExceededError');
  };
  // The store takes the host's clock when it loads (a refused write waits for room by it): the same manual one.
  const host = { setTimeout, clearTimeout, now: performance.now };
  Object.assign(globalThis, { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  performance.now = timers.now;
  const store = await load(TREE, '?copy=run');
  performance.now = host.now;
  Object.assign(globalThis, { setTimeout: host.setTimeout, clearTimeout: host.clearTimeout });
  const x = await replica(store, pass, timers, files);
  const { fs } = x;
  const refuse = r() < 0.3;
  const base = 380 + Math.floor(r() * 60);
  const calls = [];
  const snaps = [new Map(files)]; // the disk after each call
  const releases = [];
  let memory = x.inMemory();
  let window = 0;
  for (let n = 0; n < 60; n++) {
    const h = n < 45 ? base + n * 3 + Math.floor(r() * 3) : 1 + Math.floor(r() * 560);
    const k = r();
    const p = `/p${Math.floor(r() * 12)}`;
    const b = new Uint8Array([n + 1]);
    let name = 'write';
    let call = () => fs.writeFileSync(p, b);
    if (k >= 0.9) {
      name = 'chmod';
      call = () => fs.chmodSync(p, 0o600);
    } else if (k >= 0.8) {
      name = 'rename';
      call = () => fs.renameSync(p, `/r${n}`);
    } else if (k >= 0.7) {
      name = 'rm';
      call = () => fs.rmSync(p, { force: true });
    } else if (k >= 0.6) {
      name = 'mkdir';
      call = () => fs.mkdirSync(`/d${n}`);
    }
    if (kind === 'barriers') {
      const q = r();
      if (q < 0.1) {
        name = 'flush';
        call = () => void fs.flush().catch(() => {});
      } else if (q < 0.15) {
        name = 'fence';
        call = () => void fs.fence().catch(() => {});
      } else if (q < 0.2) {
        name = 'hold';
        releases.push(fs.holdSaving());
        call = () => releases.pop()();
      }
    }
    if (refuse) refusing = n > 20 && n < 50;
    const seq = fs.scheduler.sequence;
    let other;
    const e = near(h, [], () => {
      try {
        call();
      } catch (err) {
        if (err instanceof RangeError) throw err;
        other = err.code ?? err.name;
      }
    });
    const after = x.inMemory();
    const changed = [...new Set([...memory.keys(), ...after.keys()])].filter(
      (q) => memory.get(q) !== after.get(q),
    );
    memory = after;
    const fresh = [...fs.scheduler.pending.values()].filter((o) => o.operation.sequence > seq);
    const win = fresh.filter((o) => o.settleOp === undefined).length;
    window += win;
    const held = fresh.filter((o) => o.phase === 'active' || fs.scheduler.ready.includes(o)).length;
    calls.push({
      n,
      h,
      name,
      threw: !!e,
      other,
      changed,
      asked: fs.scheduler.sequence - seq,
      held,
      win,
    });
    if (r() < 0.2) await tick(40);
    snaps.push(new Map(files));
  }
  refusing = false;
  // Past the second that a refused write waits for room.
  const ans = async (p) => {
    let v;
    p.then(
      (g) => {
        v = g;
      },
      (e) => {
        v = { rejects: e.name };
      },
    );
    for (let n = 0; n < 30 && !v; n++) await tick(60);
    return v;
  };
  const look = async () => {
    const g = await ans(fs.flush());
    const mem = x.inMemory();
    const disk = await x.onDisk();
    const named = new Set();
    g?.anyFailure?.((p) => {
      named.add(p);
      return false;
    });
    const isNamed = (p) => {
      if (named.has('/')) return true;
      for (let at = p; at; at = at.slice(0, at.lastIndexOf('/'))) if (named.has(at)) return true;
      return false;
    };
    const saved = [];
    const lost = [];
    for (const p of new Set([...mem.keys(), ...disk.keys(), ...calls.flatMap((c) => c.changed)]))
      if (mem.get(p) === disk.get(p)) saved.push(`${p}=${mem.get(p) ?? 'absent'}`);
      else {
        const by = calls.filter((c) => c.changed.includes(p)).at(-1);
        // who lost it: the op without its settle; a call near the end whose change the drain never took; anything else
        const why = !by
          ? 'no call'
          : by.asked === 0 || by.held < by.asked
            ? `own: ${by.name} ${by.threw ? 'threw' : 'returned'}`
            : by.win
              ? 'window op'
              : 'queued and lost';
        lost.push({ p, named: isNamed(p), why, n: by?.n, threw: by?.threw });
      }
    return {
      flush: !g ? 'no answer' : g.rejects ? 'rejects' : g.total ? 'named' : 'clean',
      saved: saved.sort(),
      lost,
    };
  };
  const first = await look();
  let laterThrew = null;
  try {
    fs.writeFileSync('/later', new Uint8Array([7]));
  } catch (e) {
    laterThrew = e.name;
  }
  const end = await look();
  const ever = new Set();
  for (const [n, snap] of snaps.entries()) {
    const before = snaps[n - 1];
    if (before?.size === snap.size && [...snap].every(([k, v]) => before.get(k) === v)) continue;
    const then = await replica(await load(TREE, '?copy=run'), async () => {}, undefined, snap);
    for (const path of then.inMemory().keys()) ever.add(path);
  }
  console.log(
    JSON.stringify({
      seed,
      kind,
      disk0,
      window,
      refuse,
      trace: calls
        .map((c) => [c.threw ? 1 : 0, c.asked, c.held, c.win, c.changed.length].join(''))
        .join(' '),
      calls,
      memory: [...x.inMemory()].map(([k, v]) => `${k}=${v}`).sort(),
      laterThrew,
      first,
      end,
      everOnDisk: [...ever].sort(),
    }),
  );
}
if (process.argv[2]) await program(Number(process.argv[2]), process.argv[3], process.argv[4]);
else await all();
process.exit(0);
