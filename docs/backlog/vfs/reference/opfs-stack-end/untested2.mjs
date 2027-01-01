// What the probe did not measure, on code that ran (200 writes at the bottom first). TREE=<checkout> node untested2.mjs <mode>
//   lanes:  per-file, one store: writes near the end of the stack (61 heights × 17 slots) until sixteen leave a lane held with
//           nothing in flight (the disk answers at once); then `/later`: on the disk? does flush() answer?
//   gather: the replica on a manual clock: `/a` admitted at 0; at 50 ms `/b` near the end of the stack, inside the spacing (the gather
//           timer is armed in the call); at 150 ms the due timers fire. Queued and still not admitted: the timer is dead. Then `/c` at
//           300 ms and flush: `/b` on the disk? A fresh store each trial.
import { SLOTS, TREE, load, near, perFile, replica, turns } from './lib.mjs';
process.on('unhandledRejection', () => {});
const mode = process.argv[2];
const bytes = new Uint8Array([7]);
const store = await load();
const pass = async () => {};
const guard = async (p, ms = 200) => {
  let v;
  p.then(
    (g) => {
      v = `${g.total} failures`;
    },
    () => {
      v = 'rejects';
    },
  );
  await turns(20);
  for (const end = performance.now() + ms; performance.now() < end && v === undefined; )
    await turns(1);
  return v ?? 'no answer';
};
if (mode === 'lanes') {
  const { fs, onDisk } = perFile(store, pass);
  let n = 0;
  const call = () => fs.writeFileSync(`/p${n++}`, bytes);
  for (let k = 0; k < 200; k += 1) call(); // at the bottom first
  await fs.flush();
  let trials = 0;
  let held = 0;
  let threw = 0;
  outer: for (let h = 1; h < 62; h += 1)
    for (const s of SLOTS) {
      const e = near(h, s, call);
      trials += 1;
      if (e) threw += 1;
      await turns(10);
      held = fs.scheduler.activeCount;
      if (held >= 16) break outer;
    }
  fs.writeFileSync('/later', bytes);
  const flushed = await guard(fs.flush());
  const later = (await onDisk()).has('/later');
  console.log(
    JSON.stringify({
      tree: TREE.split('/').filter(Boolean).at(-1),
      mode,
      trials,
      threw,
      held,
      flushed,
      later,
    }),
  );
} else {
  const c = { trials: 0, threw: 0, queued: 0, dead: 0, bLost: 0, cLost: 0 };
  const warmRun = async (call) => {
    let now = 0;
    const armed = new Map();
    let id = 0;
    const timers = {
      now: () => now,
      setTimeout: (run, ms) => {
        armed.set(++id, { at: now + ms, run });
        return id;
      },
      clearTimeout: (k) => void armed.delete(k),
    };
    const x = await replica(store, pass, timers);
    const at = async (t) => {
      now = t;
      for (const [k, timer] of [...armed])
        if (timer.at <= now) {
          armed.delete(k);
          timer.run();
        }
      await turns(5);
    };
    x.fs.writeFileSync('/a', bytes);
    await guard(x.fs.flush()); // admitted at 0 and settled
    await at(50);
    const e = call(x.fs);
    const queued = x.fs.scheduler.pending.size > 0;
    await at(150);
    const stuck = queued && x.fs.scheduler.pending.size > 0;
    await at(300);
    x.fs.writeFileSync('/c', bytes);
    await guard(x.fs.flush());
    const disk = await x.onDisk();
    return { e, queued, stuck, b: disk.has('/b') === x.fs.existsSync('/b'), cOk: disk.has('/c') };
  };
  let current;
  const writeB = () => current.writeFileSync('/b', bytes);
  for (let n = 0; n < 200; n += 1)
    await warmRun((fs) => {
      current = fs;
      writeB();
    });
  for (let h = 1; h < 62; h += 1)
    for (const s of SLOTS) {
      const r = await warmRun((fs) => {
        current = fs;
        return near(h, s, writeB);
      });
      c.trials += 1;
      if (r.e) c.threw += 1;
      if (r.queued) c.queued += 1;
      if (r.stuck) c.dead += 1;
      if (!r.b) c.bLost += 1;
      if (!r.cOk) c.cLost += 1;
    }
  console.log(JSON.stringify({ tree: TREE.split('/').filter(Boolean).at(-1), mode, ...c }));
}
process.exit(0);
