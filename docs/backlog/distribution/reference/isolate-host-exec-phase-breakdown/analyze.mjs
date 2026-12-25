// Per exec: consecutive spans between the probe's events (CLOCK_MONOTONIC in both processes), so
// they add up to the exec's wall by construction; inside them, what the guest record names.
import { REQUIRE_CATEGORIES, isRequireRoot } from './instrument.mjs';

const sorted = (xs) => [...xs].sort((a, b) => a - b);
export const quantile = (xs, q) => {
  const s = sorted(xs);
  if (s.length === 0) return Number.NaN;
  const at = (s.length - 1) * q;
  const lo = Math.floor(at);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (at - lo);
};
export const stats = (xs) => ({
  median: quantile(xs, 0.5),
  p10: quantile(xs, 0.1),
  p90: quantile(xs, 0.9),
  n: xs.length,
});

/** The phases, in order; `sub` rows are parts of the phase above them (not added again). */
export const PHASES = [
  ['c.before', 'consumer: encode state, place on a worker, write the request'],
  ['c.encode', '  of it: state encode (writeLayeredState)', true],
  ['c.spawn', '  of it: a worker spawned (retire)', true],
  ['wire.in', 'pipe → worker: request whole on its stdin'],
  ['w.parse', 'worker: request → new Isolate (JSON parse, bookkeeping)'],
  ['w.isolate', 'worker: new ivm.Isolate + createContext'],
  ['w.bridge', 'worker: bridge wiring (callbacks, bridge eval)'],
  ['w.compile', 'guest bundle: compile (worker code cache)'],
  ['w.boot', 'guest bundle: top-level run'],
  ['w.refs', 'worker: guest references (jail.get ×7)'],
  ['r.total', 'restoreLayered (apply)'],
  ['r.copy', '  copy in: pack + state into the isolate, crossing', true],
  ['r.index', '  template index build (templateIndex)', true],
  ['r.decode', '  state decode (decodeLayeredState)', true],
  ['r.rest', '  rest (setSyncMirror, probe)', true],
  ['w.del', 'worker: jail.delete'],
  ['g.total', 'runFile (apply): the guest run'],
  ['g.setUp', '  runtime per-run install (setUp)', true],
  ['g.entry', '  program entry + main module load (root "-")', true],
  ['g.require', '  require of libraries (all categories below)', true],
  ['g.own', '  program top-level code (main exec, own time)', true],
  ['g.async', '  async rest: event loop, program async work, drain', true],
  ['w.status', 'worker: status read(s)'],
  ['w.dump', 'probe: guest record read (instrumentation only)'],
  ['s.total', 'snapshot (apply): capture'],
  ['s.guest', '  guest writeLayeredState', true],
  ['s.copy', '  copy out + crossing', true],
  ['w.state', 'worker: state frame, end bookkeeping'],
  ['w.dispose', 'worker: isolate.dispose()'],
  ['w.tail', 'worker: → exit frame written'],
  ['wire.out', 'fd 3 → consumer: exit frame read'],
  ['c.after', 'consumer: decode state, commit, settle'],
  ['c.decode', '  of it: state decode (decodeLayeredState)', true],
  // Sums of the rows above, per call.
  ['d.worker', 'sum: isolate + context + bridge wiring', true],
  ['d.consumer', 'sum: consumer before + after', true],
  ['d.gaps', 'sum: unattributed gaps (pipes, parse, refs, delete, status, frames)', true],
  ['d.unexplained', 'sum: gaps + async rest of a row with no async work', true],
];

const first = (evs, name) => evs.find((e) => e.ev === name);
const all = (evs, name) => evs.filter((e) => e.ev === name);

/**
 * One exec's phases (ms) and guest record, or a reason it is dropped. `consumer`: the consumer's
 * events; `byCall`: worker events by call.
 */
export function phasesOf(exec, consumer, byCall) {
  const inWindow = (e) => e.t >= exec.t0 - 0.001 && e.t <= exec.t1 + 0.001;
  const h = consumer.find((e) => e.ev === 'h' && inWindow(e));
  if (h === undefined) return { dropped: 'no request event' };
  const evs = byCall.get(h.call) ?? [];
  const x = consumer.find((e) => e.ev === 'x' && e.call === h.call);
  const need = {
    in: first(evs, 'in'),
    // The call's last isolate: the worker's first call per limit ≥ 128 makes a probe isolate first (`youngRoom`).
    iso: all(evs, 'iso').at(-1),
    ctx: first(evs, 'ctx'),
    compile: first(evs, 'compile'),
    boot: first(evs, 'boot'),
    restore: first(evs, 'restoreLayered'),
    run: first(evs, 'runFile'),
    snap: first(evs, 'snapshot'),
    dispose: all(evs, 'dispose').at(-1),
    exit: first(evs, 'w:exit'),
    x,
  };
  for (const [k, v] of Object.entries(need)) if (v === undefined) return { dropped: `no ${k}` };
  const cache = first(evs, 'cache');
  const enc = consumer.filter((e) => e.ev === 'enc' && e.t0 >= exec.t0 && e.t1 <= h.t);
  const dec = consumer.filter((e) => e.ev === 'dec' && e.t0 >= x.t && e.t1 <= exec.t1 + 0.001);
  const spawn = consumer.filter((e) => e.ev === 'spawn' && e.t0 >= exec.t0 && e.t1 <= h.t);
  const dump = first(evs, 'guest');
  const statusSpans = all(evs, 'status');
  const B = h.t;
  const C = need.in.t1;
  const D = need.iso.t0;
  const E = need.ctx.t1;
  const F = need.compile.t0;
  const G = need.compile.t1;
  const H = need.boot.t1;
  const I = need.restore.t0;
  const J = need.restore.t1;
  const K = need.run.t0;
  const L = need.run.t1;
  const M = need.snap.t0;
  const N = need.snap.t1;
  const O = need.dispose.t0;
  const P = need.dispose.t1;
  const Q = need.exit.t0;
  const R = x.t;
  const order = [exec.t0, B, C, D, E, F, G, H, I, J, K, L, M, N, O, P, Q, R, exec.t1];
  for (let i = 1; i < order.length; i++)
    if (!(order[i] >= order[i - 1] - 0.001)) return { dropped: `events out of order at ${i}` };
  const sum = (es) => es.reduce((a, e) => a + (e.t1 - e.t0), 0);
  const p = {
    'c.before': B - exec.t0,
    'c.encode': sum(enc),
    'c.spawn': sum(spawn),
    'wire.in': C - B,
    'w.parse': D - C,
    'w.isolate': E - D,
    'w.bridge': F - E,
    'w.compile': G - F,
    'w.boot': H - G,
    'w.refs': I - H,
    'r.total': J - I,
    'w.del': K - J,
    'g.total': L - K,
    'w.status': M - L - (dump ? dump.t1 - dump.t0 : 0),
    'w.dump': dump ? dump.t1 - dump.t0 : 0,
    's.total': N - M,
    'w.state': O - N,
    'w.dispose': P - O,
    'w.tail': Q - P,
    'wire.out': R - Q,
    'c.after': exec.t1 - R,
    'c.decode': sum(dec),
  };
  const extra = {
    call: h.call,
    pid: h.pid,
    cold: cache?.produced === true,
    statusCalls: statusSpans.length,
    isolateCpu: {
      restore: need.restore.cpu,
      run: need.run.cpu,
      snapshot: need.snap.cpu,
      boot: need.boot.cpu,
    },
    isolateWall: {
      restore: need.restore.wall,
      run: need.run.wall,
      snapshot: need.snap.wall,
      boot: need.boot.wall,
    },
  };
  p['d.worker'] = p['w.isolate'] + p['w.bridge'];
  p['d.consumer'] = p['c.before'] + p['c.after'];
  p['d.gaps'] =
    p['wire.in'] +
    p['w.parse'] +
    p['w.refs'] +
    p['w.del'] +
    p['w.status'] +
    p['w.state'] +
    p['w.tail'] +
    p['wire.out'];
  if (dump === undefined) return { phases: p, ...extra };
  // Guest record: per root|category [ms, count, bytes].
  const acc = dump.record.acc;
  const get = (key) => acc[key]?.[0] ?? 0;
  const rl =
    get('@restoreLayered|restoreLayered') +
    get('@restoreLayered|index') +
    get('@restoreLayered|decode') +
    get('@restoreLayered|fs');
  p['r.index'] = get('@restoreLayered|index');
  p['r.decode'] = get('@restoreLayered|decode');
  p['r.rest'] = rl - p['r.index'] - p['r.decode'];
  p['r.copy'] = p['r.total'] - rl;
  const sg = get('@snapshot|snapshot') + get('@snapshot|fs');
  p['s.guest'] = sg;
  p['s.copy'] = p['s.total'] - sg;
  let setUp = 0;
  let entry = 0;
  let own = 0;
  let req = 0;
  /** Per require root: category → [ms, count, bytes]. */
  const roots = {};
  for (const [key, [ms, count, bytes]] of Object.entries(acc)) {
    const bar = key.indexOf('|');
    const root = key.slice(0, bar);
    const cat = key.slice(bar + 1);
    if (root === '@setUp') setUp += ms;
    else if (root === '-') {
      if (cat === 'exec') own += ms;
      else if (!cat.startsWith('fs.')) entry += ms;
    } else if (isRequireRoot(root)) {
      roots[root] ??= {};
      roots[root][cat] = [ms, count, bytes];
      if (!cat.startsWith('fs.')) req += ms;
    }
  }
  p['g.setUp'] = setUp;
  p['g.entry'] = entry;
  p['g.require'] = req;
  p['g.own'] = own;
  p['g.async'] = p['g.total'] - setUp - entry - req - own;
  // A row whose program has no async work (empty, a bare require): its async rest is unexplained too.
  p['d.unexplained'] =
    p['d.gaps'] + (exec.row === 'empty' || exec.row.startsWith('require ') ? p['g.async'] : 0);
  return { phases: p, roots, open: dump.record.open, ...extra };
}

/** Exec rows of one consumer run → per row: phase stats, require roots' stats, e2e stats. */
export function aggregate(run) {
  const byCall = new Map();
  for (const e of run.worker) {
    if (e.call === undefined) continue;
    if (!byCall.has(e.call)) byCall.set(e.call, []);
    byCall.get(e.call).push(e);
  }
  const out = {};
  for (const exec of run.execs) {
    out[exec.row] ??= { e2e: [], warmE2e: [], items: [], dropped: [], cold: 0 };
    const row = out[exec.row];
    row.e2e.push(exec.t1 - exec.t0);
    if (run.level === 'plain') {
      row.warmE2e.push(exec.t1 - exec.t0);
      continue;
    }
    const r = phasesOf(exec, run.consumer, byCall);
    if (r.dropped) {
      row.dropped.push(r.dropped);
      continue;
    }
    if (r.cold || r.phases['c.spawn'] > 0) row.cold++;
    else row.warmE2e.push(exec.t1 - exec.t0);
    row.items.push({ e2e: exec.t1 - exec.t0, ...r });
  }
  return out;
}

export { REQUIRE_CATEGORIES };
