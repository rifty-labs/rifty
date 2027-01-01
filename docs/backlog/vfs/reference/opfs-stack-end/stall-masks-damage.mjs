// Random programs with sync fs calls near the end of the stack on `main` and on the attempt `t3/e07-oneline-kept-aside`, where an op without its executor ends:
// where is the disk of the attempt worse? The replica, code not run yet; the disk refuses or hangs for a while in half of them; one manual clock.
// BASE=<main> TREE=<attempt> node stall-masks-damage.mjs <from> <count>        a process a program, six at a time, and the sums
// TREE=<checkout> node --predictable --no-warnings --experimental-transform-types stall-masks-damage.mjs one <seed>        one program, a line of JSON
//   lost:  on the disk of `main` and equal to its memory, not so on that of the attempt (seed 102)
//   stays: on the disk of the attempt, gone from its memory by a call that returned, not on the disk of `main` (seed 782)
// BASE=<main> TREE=<attempt> node stall-masks-damage.mjs why      what lost the paths of the four seeds whose `flush()` says 0 failures: the tree after
//   each call (`torn`: in `index` and not in the list of its directory, or the other way), the batches that failed, and the program again without the calls named
// Each found one with its control: the same program without the calls that made an op without its executor (SKIP; `main` stops on such an op).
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
async function program(seed) {
  process.on('unhandledRejection', () => {});
  process.on('uncaughtException', () => {});
  let st = seed;
  const r = () => {
    st = (st + 0x6d2b79f5) | 0;
    let m = Math.imul(st ^ (st >>> 15), 1 | st);
    m = (m + Math.imul(m ^ (m >>> 7), 61 | m)) ^ m;
    return ((m ^ (m >>> 14)) >>> 0) / 4294967296;
  };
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
  const fill = async (x) => {
    const f = x.fs;
    f.mkdirSync('/a');
    f.mkdirSync('/b');
    for (let n = 0; n < 4; n++) {
      f.writeFileSync(`/a/f${n}`, new Uint8Array([200]));
      f.writeFileSync(`/p${n}`, new Uint8Array([201]));
    }
    await x.fs.flush();
    await turns(10);
  };
  const img = r() < 0.6;
  if (img)
    await fill(await replica(await load(TREE, '?copy=pre'), async () => {}, undefined, files));
  let refusing = false;
  let held = null;
  let let_ = () => {};
  const pass = async () => {
    if (held) await held;
    if (refusing) throw new DOMException('refused', 'QuotaExceededError');
  };
  const host = { setTimeout, clearTimeout, now: performance.now };
  Object.assign(globalThis, { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  performance.now = timers.now;
  const mod = await load(TREE, '?copy=run');
  performance.now = host.now;
  Object.assign(globalThis, { setTimeout: host.setTimeout, clearTimeout: host.clearTimeout });
  const x = await replica(mod, pass, timers, files);
  const fs = x.fs;
  const torn = new Set();
  const batches = [];
  let current = 'the first calls';
  if (process.env.TRACE) {
    const { scheduler } = fs;
    const { batch } = scheduler;
    const capture = fs.captureReplicaRecords;
    let thrown;
    fs.captureReplicaRecords = function (own, carried) {
      try {
        return capture.call(this, own, carried);
      } catch (error) {
        thrown = error;
        throw error;
      }
    };
    scheduler.batch = (ops) => {
      const b = { in: current, ops: ops.map((o) => `${o.op} ${o.paths.join(' > ')}`) };
      batches.push(b);
      thrown = undefined;
      const done = batch(ops);
      b.capture = thrown?.name;
      done.then(
        () => {
          b.ok = true;
        },
        (error) => {
          b.error = `${error.name}, ${error.stack
            .split('\n')[1]
            .trim()
            .replace(/\(?(file:)?\/.*\//, '(')}`;
          b.named = ops.filter((o) => o.paths.some((q) => fs.ledger.failures.has(q))).length;
        },
      );
      return done;
    };
  }
  const check = () => {
    for (const q of fs.index.keys()) {
      const cut = q.lastIndexOf('/');
      const list = fs.index.get(q.slice(0, cut) || '/')?.children;
      if (q !== '/' && !list?.has(q.slice(cut + 1))) torn.add(q);
      for (const name of fs.index.get(q).children ?? [])
        if (!fs.index.has(`${q === '/' ? '' : q}/${name}`)) torn.add(`${q} lists ${name}`);
    }
  };
  const _base = 380 + Math.floor(r() * 60);
  const mode = r();
  const refuse = mode < 0.3;
  const stuck = mode >= 0.3 && mode < 0.5;
  const P = () =>
    ['/a', '/b', '/c', ''][Math.floor(r() * 4)] +
    ['/f', '/p'][Math.floor(r() * 2)] +
    Math.floor(r() * 4);
  const D = () => ['/a', '/b', '/c', '/a/d'][Math.floor(r() * 4)];
  const SK = new Set((process.env.SKIP ?? '').split(',').filter(Boolean));
  const winCalls = [];
  let windows = 0;
  let winAt = -1;
  const calls = [];
  let mem = x.inMemory();
  const rel = [];
  const N = 60;
  {
    // first: a window op, one frame higher each time
    const kinds = [
      () => fs.writeFileSync('/p0', new Uint8Array([99])),
      () => fs.mkdirSync('/c'),
      () => fs.writeFileSync('/p9', new Uint8Array([98])),
      () => fs.chmodSync('/p1', 0o600),
      () => fs.rmSync('/p2', { force: true }),
      () => fs.renameSync('/p3', '/p8'),
    ];
    const call = kinds[img ? Math.floor(r() * 6) : Math.floor(r() * 3)];
    for (let h = 1 + Math.floor(r() * 3); h < 700 && !windows; h += 1) {
      if (SK.has(`s${h}`)) break;
      const e = near(h, [], () => {
        try {
          call();
        } catch (x) {
          if (x instanceof RangeError) throw x;
        }
      });
      if (process.env.TRACE) check();
      const a = x.inMemory();
      const ch = [...new Set([...mem.keys(), ...a.keys()])].filter((z) => mem.get(z) !== a.get(z));
      mem = a;
      const w = [...fs.scheduler.pending.values()].filter((o) => o.settleOp === undefined).length;
      windows += w;
      if (w) winCalls.push(`s${h}`);
      if (ch.length || w) calls.push({ n: -1, h, name: 'scan', threw: !!e, ch, w });
    }
    if (r() < 0.5) await tick(40);
  }
  for (let n = 0; n < N; n++) {
    const free = r() < 0.25;
    const h = 1 + Math.floor(r() * 700);
    const k = r();
    const b = new Uint8Array([n + 1]);
    const p = P();
    const q = P();
    const d = D();
    const e2 = D();
    let name;
    let call;
    if (k < 0.45) {
      name = 'write';
      call = () => fs.writeFileSync(p, b);
    } else if (k < 0.53) {
      name = 'mkdir';
      call = () => fs.mkdirSync(d);
    } else if (k < 0.6) {
      name = 'rm';
      call = () => fs.rmSync(p, { force: true });
    } else if (k < 0.65) {
      name = 'rmtree';
      call = () => fs.rmSync(d, { recursive: true, force: true });
    } else if (k < 0.72) {
      name = 'rename';
      call = () => fs.renameSync(p, q);
    } else if (k < 0.76) {
      name = 'renamedir';
      call = () => fs.renameSync(d, e2);
    } else if (k < 0.8) {
      name = 'chmod';
      call = () => fs.chmodSync(r() < 0.5 ? p : d, r() < 0.5 ? 0o600 : 0o755);
    } else if (k < 0.84) {
      name = 'utimes';
      call = () => fs.utimes(p, 1000, 2000);
    } else if (k < 0.87) {
      name = 'symlink';
      call = () => fs.symlinkSync(p, q);
    } else if (k < 0.9) {
      name = 'persist';
      call = () => void fs.persistMutation(() => fs.writeFileSync(p, b)).catch(() => {});
    } else if (k < 0.92) {
      name = 'fsync';
      call = () => void fs.syncFile(p)?.catch(() => {});
    } else if (k < 0.96) {
      name = 'flush';
      call = () => void fs.flush().catch(() => {});
    } else if (k < 0.98) {
      name = 'fence';
      call = () => void fs.fence().catch(() => {});
    } else {
      name = 'hold';
      rel.push(fs.holdSaving());
      call = () => rel.pop()?.();
    }
    if (refuse) refusing = n > 15 && n < 50;
    if (stuck && n === 20)
      held = new Promise((res) => {
        let_ = res;
      });
    if (stuck && n === 45) {
      held = null;
      let_();
      await turns(6);
    }
    if (SK.has(String(n))) call = () => {};
    const seq = fs.scheduler.sequence;
    let other;
    const run = () => {
      try {
        call();
      } catch (err) {
        if (err instanceof RangeError) throw err;
        other = err.code ?? err.name;
      }
    };
    current = `call ${n}, ${name}, ${free ? 'the stack free' : `${h} frames`}`;
    let err;
    if (free) {
      try {
        run();
      } catch (e) {
        err = e;
      }
    } else err = near(h, [], run);
    current = 'a turn of its own';
    if (process.env.TRACE) check();
    const a = x.inMemory();
    const ch = [...new Set([...mem.keys(), ...a.keys()])].filter((z) => mem.get(z) !== a.get(z));
    mem = a;
    const fresh = [...fs.scheduler.pending.values()].filter((o) => o.operation.sequence > seq);
    const w = fresh.filter((o) => o.settleOp === undefined).length;
    if (w) winCalls.push(String(n));
    if (w && winAt < 0) winAt = n;
    windows += w;
    calls.push({ n, h: free ? 0 : h, name, threw: !!err, other, ch, w });
    const t = r();
    if (t < 0.25) await tick(40);
    else if (t < 0.27) await tick(31000);
  }
  refusing = false;
  held = null;
  let_();
  await turns(6);
  while (rel.length) rel.pop()();
  const ans = async (p) => {
    let v;
    p.then(
      (g) => {
        v = g ?? { total: 0 };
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
    const m = x.inMemory();
    const dk = await x.onDisk();
    const named = new Set();
    g?.anyFailure?.((p) => {
      named.add(p);
      return false;
    });
    const isN = (p) => {
      if (named.has('/')) return true;
      for (let a = p; a; a = a.slice(0, a.lastIndexOf('/'))) if (named.has(a)) return true;
      return false;
    };
    const saved = [];
    const lost = [];
    for (const p of new Set([...m.keys(), ...dk.keys(), ...calls.flatMap((c) => c.ch)]))
      if (m.get(p) === dk.get(p)) saved.push(`${p}=${m.get(p) ?? 'absent'}`);
      else {
        const by = calls.filter((c) => c.ch.includes(p)).at(-1);
        lost.push({
          p,
          named: isN(p),
          threw: by?.threw,
          n: by?.n,
          anyReturned: calls.some((c) => c.ch.includes(p) && !c.threw),
        });
      }
    return {
      flush: !g ? 'no answer' : g.rejects ? 'rejects' : g.total ? 'named' : 'clean',
      saved: saved.sort(),
      lost,
      disk: [...dk].map(([a, b]) => `${a}=${b}`).sort(),
      mem: [...m.keys()],
    };
  };
  const first = await look();
  let lt = null;
  try {
    fs.writeFileSync('/later', new Uint8Array([7]));
  } catch (e) {
    lt = e.name;
  }
  const end = await look();
  const fence = await ans(fs.fence());
  fs.closeAll();
  await turns(10);
  console.log(
    JSON.stringify({
      seed,
      img,
      mode: refuse ? 'refuse' : stuck ? 'stuck' : 'ok',
      windows,
      winCalls,
      winAt,
      calls,
      lt,
      first,
      end,
      ...(process.env.TRACE ? { torn: [...torn], batches } : {}),
      fence: !fence ? 'no answer' : (fence.rejects ?? 'resolves'),
    }),
  );
}

async function all(from, count) {
  const run = promisify(execFile);
  const at = async (tree, args, skip = '') =>
    JSON.parse(
      (
        await run(
          process.execPath,
          [
            '--predictable',
            '--no-warnings',
            '--experimental-transform-types',
            fileURLToPath(import.meta.url),
            'one',
            ...args,
          ],
          { env: { ...process.env, TREE: tree, SKIP: skip }, maxBuffer: 1 << 27 },
        )
      ).stdout,
    );
  const M = process.env.BASE;
  const H = TREE;
  const jobs = Array.from({ length: count }, (_, n) => [String(from + n)]);
  const content = (s) => s.filter((e) => !e.endsWith('=absent'));
  const path = (e) => e.slice(0, e.indexOf('='));
  const lost = (m, h) =>
    content(m.end.saved)
      .filter((e) => !h.end.saved.includes(e))
      .map(path);
  const stays = (m, h) => {
    const mem = new Set(h.end.mem);
    const md = new Set(m.end.disk.map(path));
    return h.end.lost.filter(
      (l) => !l.threw && !mem.has(l.p) && h.end.disk.some((e) => path(e) === l.p) && !md.has(l.p),
    );
  };
  const silentOf = (x, ps) => ps.filter((p) => x.end.lost.some((l) => l.p === p && !l.named));
  const ghosts = (x) => {
    const mem = new Set(x.end.mem);
    return x.end.disk.map(path).filter((p) => !mem.has(p));
  };
  const c = {};
  const add = (k, n = 1) => {
    c[k] = (c[k] ?? 0) + n;
  };
  let broken = 0;
  const one = async (job) => {
    let m;
    let h;
    try {
      [m, h] = await Promise.all([at(M, job), at(H, job)]);
    } catch (e) {
      broken++;
      console.log('broken', job.join(' '), String(e).slice(0, 200));
      return;
    }
    add('pairs');
    if (!m.windows && !h.windows) {
      add('no such op');
      const k = (x) => JSON.stringify([x.calls, x.first, x.end]);
      if (k(m) !== k(h)) {
        add('no such op, DIFFERENT');
        console.log('DIFFERENT', job.join(' '));
      }
      return;
    }
    add('with such an op');
    const L = lost(m, h);
    const S = stays(m, h);
    if (!L.length && !S.length) return;
    if (L.length) add('KIND lost');
    if (S.length) {
      add('KIND stays');
      if (S.some((l) => !l.named)) add('KIND stays, a path not named');
    }
    let skip = [];
    let cm;
    let tries = 0;
    for (; tries < 12; tries++) {
      cm = await at(M, job, skip.join());
      if (!cm.windows) break;
      skip = [...new Set([...skip, ...cm.winCalls])];
    }
    const ch = await at(H, job, skip.join());
    const clean = !cm.windows && !ch.windows;
    const same = JSON.stringify(cm.end) === JSON.stringify(ch.end);
    const say = (kind, ps, holds) => {
      add(
        `${kind}: control ${!clean ? 'has such an op still' : `${same ? 'both sides the same' : 'the sides DIFFER'}, ${holds(cm) && holds(ch) ? 'both lose it so too' : holds(cm) || holds(ch) ? 'ONE loses it so' : 'neither loses it so'}`}`,
      );
      console.log(
        kind,
        job.join(' '),
        ps.join(),
        `main ${m.end.flush}, head ${h.end.flush}${silentOf(h, ps).length ? ', not named' : ', named'} | skipped ${skip.join()} | control ${cm.end.flush}/${ch.end.flush} same ${same}`,
      );
    };
    if (L.length) say('lost', L, (x) => L.some((p) => x.end.lost.some((l) => l.p === p)));
    if (S.length)
      say(
        'stays',
        S.map((l) => l.p),
        (x) => S.some((l) => ghosts(x).includes(l.p)),
      );
  };
  const next = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) await one(j);
  };
  await Promise.all(Array.from({ length: 6 }, next));
  console.log(`## ${`seeds ${from}..${from + count - 1}`}: broken ${broken}`);
  for (const [k, n] of Object.entries(c).sort()) console.log(String(n).padStart(5), k);
}
async function why() {
  const run = promisify(execFile);
  const flags = ['--predictable', '--no-warnings', '--experimental-transform-types'];
  const at = async (tree, seed, skip) => {
    const env = { ...process.env, TREE: tree, SKIP: skip, TRACE: '1' };
    const args = [...flags, fileURLToPath(import.meta.url), 'one', seed];
    return JSON.parse((await run(process.execPath, args, { env, maxBuffer: 1 << 27 })).stdout);
  };
  const on = (x, p) =>
    x.end.disk.find((e) => e.startsWith(`${p}=`))?.slice(p.length + 1) ?? 'absent';
  for (const [seed, skip, paths] of [
    ['102', '21', ['/b/p2']],
    ['350', '56', ['/a/f3']],
    ['648', '55', ['/b', '/b/f0', '/b/f3', '/b/p1']],
    ['782', '28,48', ['/c', '/b/f3']],
  ]) {
    const m = await at(process.env.BASE, seed, '');
    const h = await at(TREE, seed, '');
    const less = await at(TREE, seed, skip);
    console.log(`seed ${seed}, the attempt: torn after some call: ${h.torn.join(' ') || 'none'}`);
    for (const b of h.batches.filter((x) => x.error))
      console.log(
        `  batch started in ${b.in}: ${b.ops.length} ops, capture ${b.capture ?? 'does not throw'}, rejects with ${b.error}, ops named by a failure: ${b.named}`,
      );
    const say = (x) =>
      `flush() ${x.end.flush}, ops without executor ${x.windows}, ${paths.map((p) => `${p} ${x.end.lost.some((l) => l.p === p) ? 'NOT as in memory' : 'as in memory'}`).join(', ')}`;
    console.log(`  whole program: ${say(h)}`);
    console.log(`  without calls ${skip}: ${say(less)}`);
    if (seed === '102' || seed === '350')
      for (const p of paths) {
        const wrote = m.batches.filter((b) => b.ok);
        console.log(
          `  ${p} on the disk of main: ${on(m, p)}; saved batches of main with an op on it: ${wrote.filter((b) => b.ops.some((o) => o.split(' ').includes(p))).length}`,
        );
        console.log(`  ${p} on the disk of the attempt: ${on(h, p)}`);
      }
  }
}
if (process.argv[2] === 'why') await why();
else if (process.argv[2] === 'one') await program(Number(process.argv[3]));
else await all(Number(process.argv[2]), Number(process.argv[3]));
process.exit(0);
