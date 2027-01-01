// What of a random program near the end of the stack is on the disk, two checkouts side by side. The replica, code not run yet.
// BASE=<checkout of main> TREE=<another> node disk-programs.mjs                   all: 360 seeds x 4, a process each, eight at a time, and the sums (two minutes)
// TREE=<checkout> node --predictable disk-programs.mjs <seed> <calls|barriers> <empty|image>     one program, a line of JSON; the same bytes each time
//   calls: 60 calls (write, mkdir, rm, rename, chmod) at random heights; barriers: flush(), fence() and the end of a hold() among them, at such
//   heights too. In 3 programs of 10 the disk refuses for a while. image: the disk holds an image already (by another copy of the code). A manual clock.
// Then, the stack free: flush, `/later`, flush. saved: memory and disk agree on the path; lost: they do not, `named` by a failure or silent; why: which
// call lost it: `window op` (its save's promise got no executor), `own` (the drain never took the change of that call), `queued and lost` (it did).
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
          if (!main.window && !head.window)
            add(
              c,
              text([main.trace, main.first, main.end]) === text([head.trace, head.first, head.end])
                ? 'no window op, all the same'
                : 'no window op, DIFFERENT',
            );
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
          // A path gone from memory, never on the disk of main (nothing is): head has it stale.
          for (const [w, entry] of gone)
            if (entry.endsWith('=absent') && w === 'end') {
              const path = entry.slice(0, -7);
              const lost = head.end.lost.find((l) => l.p === path);
              add(
                c,
                content(main.end.saved).length === 0 && lost?.named
                  ? "main's disk empty; head has the removed file stale, the removal named by flush()"
                  : 'removal on the disk of main, not of head',
              );
              console.log(`  seed ${seed} ${kind} ${disk}: ${path}`);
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
            const silent = x.end.flush === 'clean' ? x.end.lost.filter((l) => !l.named) : [];
            add(c, `clean flush(), a change lost: ${side}`, Number(silent.length > 0));
            if (silent.length > 0)
              add(
                why,
                `${side}, ${silent.some((l) => !l.why.startsWith('own')) ? 'a batch that a flush(), fence() or hold() led' : 'only changes of the calls that threw'}`,
              );
            if (side === 'head')
              add(
                c,
                'of those, a path that main did save',
                Number(silent.some((l) => !main.end.lost.some((m) => m.p === l.p))),
              );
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
  const x = await replica(await load(TREE, '?copy=run'), pass, timers, files);
  const { fs } = x;
  const refuse = r() < 0.3;
  const base = 380 + Math.floor(r() * 60);
  const calls = [];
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
  }
  refusing = false;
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
    for (let n = 0; n < 8 && !v; n++) await tick(60);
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
          : by.win
            ? 'window op'
            : by.asked === 0 || by.held < by.asked
              ? `own: ${by.name} ${by.threw ? 'threw' : 'returned'}`
              : 'queued and lost';
        lost.push({ p, named: isNamed(p), why, n: by?.n });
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
    }),
  );
}
if (process.argv[2]) await program(Number(process.argv[2]), process.argv[3], process.argv[4]);
else await all();
process.exit(0);
