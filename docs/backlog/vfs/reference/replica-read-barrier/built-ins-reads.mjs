// `../opfs-stack-end/built-ins.mjs` with replica reads added: READS=1 puts 1-4 reads (`OpfsFsSync.readBarrier`, the
// barrier `ReplicaVfs` awaits before its store call) among the random steps; each is logged when it answers, so the log
// shows its order against `flush`, `fence` and the writes (#n: the n-th of these calls in the program). Without READS the programs are that stand's. DIFF=1 prints the
// first differing lines of each program that differs.
// BASE=<checkout of main> TREE=<another> node --no-warnings --experimental-transform-types built-ins-reads.mjs replica <programs>
import { TREE, gate, load, perFile, replica, turns } from '../opfs-stack-end/lib.mjs';

const BASE = process.env.BASE ?? TREE;
const [layout, programs] = [process.argv[2], Number(process.argv[3])];
Date.now = () => 1_000_000; // before the store loads: it takes the clock then
const sides = [await load(BASE), await load(TREE)];

let counting = false;
let inside = false;
let counts = Object.create(null);
function watch(owner, label, keys = Reflect.ownKeys(owner)) {
  for (const key of keys) {
    const own = Object.getOwnPropertyDescriptor(owner, key);
    if (key === 'constructor' || typeof own?.value !== 'function') continue;
    const native = own.value;
    const { apply } = Reflect;
    Object.defineProperty(owner, key, {
      ...own,
      value(...given) {
        if (counting) {
          const name = `${inside ? 'in ' : 'out'} ${label}.${String(key)}`;
          counts[name] = (counts[name] ?? 0) + 1;
        }
        return apply(native, this, given);
      },
    });
  }
}
watch(Promise.prototype, 'Promise.prototype');
watch(Promise, 'Promise', ['resolve', 'reject', 'all', 'allSettled', 'race']);
for (const kind of [Array, Map, Set, WeakMap, WeakSet, String])
  watch(kind.prototype, `${kind.name}.prototype`);
watch(Object, 'Object');
watch(Math, 'Math', ['max', 'min', 'floor']);
watch(globalThis, 'globalThis', ['queueMicrotask']);

function random(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}
const PATHS = ['/a', '/b', '/d', '/d/x', '/d/y', '/d/e', '/d/e/z', '/g', '/g/h'];

async function program(store, seed) {
  const roll = random(seed);
  const pick = (from) => from[Math.floor(roll() * from.length)];
  const log = [];
  let clockNow = 0;
  let last = 0;
  const armed = new Map();
  const timers = {
    now: () => clockNow,
    setTimeout: (run, ms) => {
      last += 1;
      armed.set(last, { at: clockNow + ms, run });
      return last;
    },
    clearTimeout: (id) => void armed.delete(id),
  };
  const { pass, hold, free } = gate();
  let refuses = false;
  const io = async () => {
    await pass();
    if (refuses) throw new DOMException('full', 'QuotaExceededError');
  };
  const subject =
    layout === 'files' ? perFile(store, io, timers) : await replica(store, io, timers);
  const { fs } = subject;
  let calls = 0;
  const say = (step, call) => {
    const numbered = /^(read|flush|fence)/.test(step);
    if (numbered) calls += 1;
    const name = numbered ? `${step} #${calls}` : step;
    let given;
    inside = true;
    try {
      given = call();
    } catch (error) {
      inside = false;
      log.push(`${name} ! ${error.code ?? error.name}`);
      return;
    }
    inside = false;
    given?.then?.(
      (report) =>
        log.push(
          `${name} ${report?.total ?? ''} ${report?.failures?.map(({ op, path }) => op + path) ?? ''}`,
        ),
      (error) => log.push(`${name} rejects ${error.code ?? error.name}`),
    );
  };
  for (let step = 0; step < 60; step += 1) {
    const kind = roll();
    const path = pick(PATHS);
    const other = pick(PATHS);
    if (kind < 0.3) say(`write ${path}`, () => fs.writeFileSync(path, new Uint8Array([step])));
    else if (kind < 0.42)
      say(`mkdir ${path}`, () => fs.mkdirSync(path, { recursive: step % 2 === 0 }));
    else if (kind < 0.5) say(`rm ${path}`, () => fs.rmSync(path, { recursive: true }));
    else if (kind < 0.6) say(`rename ${path} ${other}`, () => fs.renameSync(path, other));
    else if (kind < 0.65) say(`chmod ${path}`, () => fs.chmodSync(path, 0o600));
    else if (kind < 0.7) say(`utimes ${path}`, () => fs.utimes(path, 1_000, 1_000 * step));
    else if (kind < 0.76) say(`fsync ${path}`, () => fs.syncFile(path, true));
    else if (kind < 0.84) say('flush', () => fs.flush());
    else if (kind < 0.87) say('fence', () => fs.fence());
    else if (process.env.READS && kind < 0.9 && roll() < 0.5) {
      const children = roll() < 0.3;
      for (let n = 0, k = 1 + Math.floor(roll() * 4); n < k; n += 1) {
        const at = pick(PATHS);
        say(
          `read ${at}${children ? '/' : ''}`,
          () => fs.readBarrier(at, children) ?? Promise.resolve({ total: 'none' }),
        );
      }
    } else if (kind < 0.9) refuses = process.env.HEALTHY ? false : !refuses;
    else if (kind < 0.93) hold();
    else if (kind < 0.96) await free();
    else {
      clockNow += pick([10, 100, 1_000, 40_000]);
      for (const [id, { at, run }] of [...armed]) if (at <= clockNow && armed.delete(id)) run();
    }
    if (roll() < 0.4) await turns(2);
  }
  refuses = false;
  await free();
  say('flush', () => fs.flush());
  await turns(20);
  log.push(JSON.stringify([...subject.inMemory()]));
  return log.join('\n');
}

process.on('unhandledRejection', () => {});
const totals = [];
const logs = [];
for (const store of sides) {
  await program(store, 0); // what runs once only is not counted
  counts = Object.create(null);
  const own = [];
  for (let seed = 1; seed <= programs; seed += 1) {
    counting = true;
    const log = await program(store, seed);
    counting = false;
    own.push(log);
  }
  totals.push(counts);
  logs.push(own);
}
const [base, tree] = totals;
const same = logs[0].filter((log, n) => log === logs[1][n]).length;
if (process.env.DIFF)
  for (let n = 0; n < programs; n += 1)
    if (logs[0][n] !== logs[1][n]) {
      const a = logs[0][n].split('\n');
      const b = logs[1][n].split('\n');
      const at = a.findIndex((line, i) => line !== b[i]);
      console.log(
        `seed ${n + 1} first diff at line ${at}:\n  base: ${a.slice(Math.max(0, at - 2), at + 4).join(' | ')}\n  tree: ${b.slice(Math.max(0, at - 2), at + 4).join(' | ')}`,
      );
    }
console.log(`${layout}: ${same} of ${programs} programs say the same on both; ${BASE} -> ${TREE}`);
for (const name of [...new Set([...Object.keys(base), ...Object.keys(tree)])].sort())
  if ((base[name] ?? 0) !== (tree[name] ?? 0))
    console.log(`  ${name}: ${base[name] ?? 0} -> ${tree[name] ?? 0}`);
process.exit(0);
