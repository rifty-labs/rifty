import { registerHooks } from 'node:module';
// What the probe did not measure (E07, one line in `settle`). TREE=<checkout> node untested.mjs <mode>
// A fresh copy of the code at each height 1..699 (code not run yet), the replica unless said; one line per position found.
//   refused:   the window op (its `settled` got no executor, `settleOp` absent) in a batch the disk refuses
//   timedout:  the window op in a batch held past its report bound, then let go
//   persist:   the window op made by `persistMutation` (the async surface); what its promise says
//   two:       two window ops in one batch
//   reporting: an op whose `resetReporting` executor did not run (`settleOp` there)
//   close:     `closeAll()` at once after the window op: is the writer's guard let go (what it waits for resolves)?
//   files:     per-file, the window op: does it ever end (no lane is taken for it)?
//   hold:      the end of a `hold()` near the end of the stack, one write held; sums only
// Per position: flush0 / fence0 = first answers; later = `/later` on the disk after write + flush; x = the call's own path on the disk.
import { TREE, gate, load, near, perFile, replica, standingClock, turns } from './lib.mjs';
registerHooks({
  resolve(s, c, next) {
    const f = next(s, c);
    const k = /\?copy=\d+$/.exec(c.parentURL ?? '');
    return k && f.url.startsWith('file:') && !f.url.includes('?') ? { ...f, url: f.url + k[0] } : f;
  },
});
const heard = new Set();
process.on('unhandledRejection', (e) => heard.add(String(e).slice(0, 60)));
process.on('uncaughtException', (e) => {
  if (!/stack size|settleOp/.test(String(e))) {
    console.error(e);
    process.exit(1);
  }
  heard.add(`uncaught ${String(e).slice(0, 60)}`);
});
const mode = process.argv[2];
const bytes = new Uint8Array([7]);
const guard = async (p, ms = 200) => {
  let v;
  p.then(
    (g) => {
      v = g === undefined ? 'resolves' : `resolves, ${g.total} failures`;
    },
    (e) => {
      v = `rejects ${e?.name}`;
    },
  );
  await turns(20);
  for (const end = performance.now() + ms; performance.now() < end && v === undefined; )
    await turns(1);
  return v ?? 'no answer';
};
const windowOps = (fs) =>
  [...fs.scheduler.pending.values()].filter((op) => op.settleOp === undefined).length;
const reportingLost = async (fs) => {
  let n = 0;
  for (const op of fs.scheduler.pending.values()) {
    if (op.settleOp === undefined) continue;
    const r = await Promise.race([
      op.reporting.then(
        () => 'ok',
        () => 'rejected',
      ),
      turns(2).then(() => 'open'),
    ]);
    if (r === 'rejected') n += 1;
  }
  return n;
};
const found = [];
const sums = { trials: 0, threw: 0, heldLost: 0, dead: 0 };
for (let h = 1; h < 700; h += 1) {
  const s = await load(TREE, `?copy=${h}`);
  const g = gate();
  let refusing = false;
  const pass = async () => {
    await g.pass();
    if (refusing) throw new DOMException('refused', 'QuotaExceededError');
  };
  const clock = mode === 'timedout' ? standingClock() : undefined;
  const x = mode === 'files' ? perFile(s, pass) : await replica(s, pass, clock?.timers);
  const fs = x.fs;
  let guardClosed = 0; // the writer's sync access handle: closed by `closeAll()` once what it waits for has settled
  if (mode === 'close') {
    const close = x.fs.replica.closeAfter.bind(x.fs.replica);
    x.fs.replica.closeAfter = (settled) => {
      settled.then(
        () => {
          guardClosed = 1;
        },
        () => {},
      );
      close(settled);
    };
  }
  const out = { h };
  sums.trials += 1;
  if (mode === 'hold') {
    const release = fs.holdSaving();
    fs.writeFileSync('/a', bytes);
    await turns(2);
    const e = near(h, [], release);
    if (e) sums.threw += 1;
    await new Promise((r) => setTimeout(r, 150)); // past the 100 ms spacing
    await turns(5);
    if (!(await x.onDisk()).has('/a')) {
      sums.heldLost += 1;
      if (process.env.AT)
        found.push({
          h,
          threw: e?.name ?? null,
          holds: fs.scheduler.holds,
          ready: fs.scheduler.ready.length,
          active: fs.scheduler.activeCount,
          timer: fs.scheduler.gatherTimer !== null,
          sched: fs.scheduler.batchScheduled,
        });
    }
    fs.writeFileSync('/later', bytes);
    await guard(fs.flush());
    if (!(await x.onDisk()).has('/later')) sums.dead += 1;
    continue;
  }
  if (mode === 'refused') refusing = true;
  if (mode === 'timedout') g.hold();
  let p;
  const call =
    mode === 'persist'
      ? () => {
          p = fs.persistMutation(() => fs.writeFileSync('/x', bytes));
        }
      : () => fs.writeFileSync('/x', bytes);
  const e = near(h, [], call);
  if (e) sums.threw += 1;
  out.threw = e?.name ?? null;
  if (mode === 'two' && windowOps(fs) === 1) {
    const e2 = near(h, [], () => fs.writeFileSync('/y', bytes));
    out.threw2 = e2?.name ?? null;
  }
  const w = mode === 'reporting' ? await reportingLost(fs) : windowOps(fs);
  if (w === 0 || (mode === 'two' && w < 2)) continue;
  out.ops = w;
  if (mode === 'files') {
    await turns(20);
    out.pendingAfter = fs.scheduler.pending.size;
    out.active = fs.scheduler.activeCount;
    out.x = (await x.onDisk()).has('/x');
    found.push(out);
    continue;
  }
  if (p) p.catch(() => {});
  if (mode === 'close') {
    fs.closeAll(); // at once, the window op's batch not settled yet
    await new Promise((r) => setTimeout(r, 200));
    out.pendingAfter = fs.scheduler.pending.size;
    out.guardClosed = guardClosed;
    found.push(out);
    continue;
  }
  const settledAll = async () => {
    for (
      let end = performance.now() + 200;
      performance.now() < end && fs.scheduler.pending.size > 0;
    )
      await turns(1);
    return fs.scheduler.pending.size;
  };
  const f0 = fs.flush();
  const fence0 = fs.fence();
  fence0.catch(() => {});
  out.flush0 = await guard(f0);
  out.fence0 = await guard(fence0);
  if (mode === 'timedout') {
    clock.expire(); // the report bound of the batch in flight
    out.flushHeld = await guard(fs.flush());
    await g.free();
  }
  out.pendingAfter = await settledAll(); // the batch has settled, refused or not
  out.flush1 = await guard(fs.flush());
  if (p) out.persist = await guard(p);
  refusing = false;
  fs.writeFileSync('/later', bytes);
  out.flushLater = await guard(fs.flush());
  const disk = await x.onDisk();
  out.later = disk.has('/later');
  out.x = disk.has('/x');
  if (mode === 'two') out.y = disk.has('/y');
  out.pendingEnd = fs.scheduler.pending.size;
  found.push(out);
}
for (const f of found) console.log(JSON.stringify(f));
console.log(
  JSON.stringify({
    tree: TREE.split('/').filter(Boolean).at(-1),
    mode,
    ...sums,
    found: found.length,
    heard: [...heard],
  }),
);
process.exit(0);
