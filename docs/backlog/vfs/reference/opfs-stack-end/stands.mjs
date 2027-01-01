// A sync fs call near the end of the stack, 1 037 trials: 61 heights × 17 one-slot steps, a fresh store each. Trials, not distances: a frame may
// be shorter than 17 slots, and steps of two heights then meet. In three states:
//   ordinary: an idle drain, the realm's own clock;
//   stuck-files: per-file, sixteen writes hold every lane, all past their report bound;
//   stuck-replica: the batch in flight is past its bound.
// node --no-warnings --experimental-transform-types stands.mjs <state>                      all cases, a process each, and the sums
// node --no-warnings --experimental-transform-types stands.mjs <state> <layout> <calls> <n>  some calls, in this order, after n runs of each
// `n` runs at the bottom of the stack come first, 1 and 200; the trials themselves go on warming the code.
// silent: a change in memory, not on the disk, in no failure of flush(); before: of those, the drain was not asked; returned: of those, the call
// threw nothing; waits: flush() does not answer.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SLOTS,
  TREE,
  answer,
  gate,
  load,
  near,
  perFile,
  replica,
  standingClock,
  turns,
  unnamed,
} from './lib.mjs';

const bytes = new Uint8Array([7]);
const CALLS = {
  write: (fs) => fs.writeFileSync('/d/x', bytes),
  overwrite: (fs) => fs.writeFileSync('/d/f', new Uint8Array([8, 8])),
  mkdir: (fs) => fs.mkdirSync('/d/m'),
  rmfile: (fs) => fs.rmSync('/d/f'),
  rmtree: (fs) => fs.rmSync('/d', { recursive: true }),
  renamefile: (fs) => fs.renameSync('/d/f', '/d/g'),
  renamedir: (fs) => fs.renameSync('/d', '/e'),
  chmod: (fs) => fs.chmodSync('/d/f', 0o600),
  utimes: (fs) => fs.utimes('/d/f', 1_000, 2_000),
  symlink: (fs) => fs.symlinkSync('/d/f', '/d/l'),
};
const BOTH = ['write', 'overwrite', 'mkdir', 'rmfile', 'rmtree', 'renamefile', 'renamedir'];
const REPLICA = ['chmod', 'utimes', 'symlink'];
const WARM = [1, 200];

const [state, layout, names, warm] = process.argv.slice(2);

async function make(store) {
  const { pass, hold, free } = gate();
  const clock = state === 'ordinary' ? undefined : standingClock();
  const subject =
    layout === 'files'
      ? perFile(store, pass, clock?.timers)
      : await replica(store, pass, clock?.timers);
  const { fs } = subject;
  fs.mkdirSync('/d');
  fs.writeFileSync('/d/f', bytes);
  await fs.flush();
  if (clock) {
    hold();
    const ahead = layout === 'files' ? 16 : 1;
    for (let n = 0; n < ahead; n += 1) fs.writeFileSync(`/ahead${n}`, bytes);
    void fs.flush();
    await turns(3);
    clock.expire();
    fs.writeFileSync('/behind', bytes);
  }
  return { ...subject, free };
}

/** The real clock of an idle drain: a flush that answers does in some turns; one that does not gets a tenth of a second too.
 * By turns, not by a timer: one that ran out of stack inside Node may leave its timers dead. */
const settled = async (fs) => {
  const report = await answer(fs.flush());
  if (report || state !== 'ordinary') return report;
  let late;
  fs.flush().then((given) => {
    late = given;
  });
  for (const end = performance.now() + 100; performance.now() < end && !late; ) await turns(1);
  return late;
};

async function cases() {
  Error.stackTraceLimit = 50;
  const store = await load();
  let uncaught = 0;
  process.on('uncaughtException', (error) => {
    // Of `main`: an op stored without the means to end it throws from a microtask when its I/O ends.
    if (!/stack size|settleOp/.test(String(error))) {
      console.error(error);
      process.exit(1);
    }
    uncaught += 1;
  });
  process.on('unhandledRejection', () => {});
  for (const name of names.split(',')) {
    // One function, run at the bottom first: a compile at the end of the stack always throws.
    let current;
    const call = () => CALLS[name](current);
    for (let n = 0; n < Number(warm); n += 1) {
      const { fs, free } = await make(store);
      current = fs;
      call();
      await free();
      await answer(fs.flush());
    }
    const count = {
      threw: 0,
      waits: 0,
      silent: 0,
      before: 0,
      returned: 0,
      waitsStuck: 0,
      silentStuck: 0,
    };
    for (let height = 1; height < 62; height += 1)
      for (const slots of SLOTS) {
        const subject = await make(store);
        const { fs, free } = subject;
        const offers = () => fs.ledger.offered ?? fs.scheduler.sequence;
        const had = offers();
        current = fs;
        const error = near(height, slots, call);
        if (error !== undefined) count.threw += 1;
        // Offered: the drain was asked, or the accounting of the attempt counted it.
        const offered = offers() > had || String(error?.stack).includes('OpfsDrainScheduler.');
        if (state !== 'ordinary') {
          const report = await answer(fs.flush());
          if (!report) count.waitsStuck += 1;
          else if ((await unnamed(subject, report)).length > 0) count.silentStuck += 1;
          await free();
        }
        const report = await settled(fs);
        if (!report) count.waits += 1;
        else if ((await unnamed(subject, report)).length > 0) {
          count.silent += 1;
          if (!offered) count.before += 1;
          if (error === undefined) count.returned += 1;
        }
      }
    console.log(JSON.stringify({ state, layout, name, warm: Number(warm), ...count, uncaught }));
  }
  process.exit(0);
}

async function all() {
  const list = [];
  for (const kind of ['files', 'replica']) {
    if (state !== 'ordinary' && state !== `stuck-${kind}`) continue;
    for (const name of kind === 'files' ? BOTH : [...BOTH, ...REPLICA])
      for (const runs of WARM) list.push([kind, name, String(runs)]);
  }
  const rows = [];
  const next = async () => {
    for (let job = list.shift(); job; job = list.shift()) rows.push(JSON.parse(await one(job)));
  };
  await Promise.all([next(), next(), next()]);
  const sum = {};
  for (const { state: _state, layout: kind, name, warm: runs, ...count } of rows.sort((a, b) =>
    `${a.layout} ${a.name} ${a.warm}`.localeCompare(`${b.layout} ${b.name} ${b.warm}`),
  )) {
    console.log(kind.padEnd(8), name.padEnd(11), String(runs).padStart(3), JSON.stringify(count));
    for (const [key, value] of Object.entries(count)) sum[key] = (sum[key] ?? 0) + value;
  }
  console.log(`${state}: ${rows.length} cases of 1037, sum ${JSON.stringify(sum)} (${TREE})`);
}

function one(job) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--no-warnings',
        '--experimental-transform-types',
        fileURLToPath(import.meta.url),
        state,
        ...job,
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.on('close', (code) =>
      code === 0 ? resolve(out) : reject(new Error(`${state} ${job.join(' ')}: exit ${code}`)),
    );
  });
}

if (names) await cases();
else await all();
