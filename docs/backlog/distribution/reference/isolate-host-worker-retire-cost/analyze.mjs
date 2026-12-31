// Tables from a plan's raw output: `node analyze.mjs <plan out dir> [--json]`.
// Per block: calls, retirements, waits (request ≥ 50 ms between its write and the worker's read), colds (a call that
// was its worker's first, the process's first worker excluded), all per 1000 calls; the worker's own RSS at each
// judgement (templates out) — median / p90 / max over all, and by call index on its worker; what the free leaves
// (the least read of the 150 ms course, or the settled read); glibc's numbers at judgement; peaks; latency.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

const MiB = 1024 * 1024;
const q = (xs, p) => {
  if (xs.length === 0) return Number.NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const med = (xs) => q(xs, 0.5);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function block(dir) {
  const c = JSON.parse(readFileSync(join(dir, 'calls.json'), 'utf8'));
  const rss = JSON.parse(readFileSync(join(dir, 'rss.json'), 'utf8'));
  const smaps = existsSync(join(dir, 'smaps.json'))
    ? JSON.parse(readFileSync(join(dir, 'smaps.json'), 'utf8'))
    : [];
  const logs = {};
  for (const f of existsSync(join(dir, 'plog'))
    ? readdirSync(join(dir, 'plog')).filter((f) => f.endsWith('.jsonl'))
    : []) {
    logs[Number(f.split('.')[0])] = readFileSync(join(dir, 'plog', f), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  }
  const write = new Map(c.writes.map((w) => [`${w.pid}:${w.call}`, w.t]));
  const firstPid = [...c.workers].sort((a, b) => a.spawned - b.spawned)[0]?.pid;
  const startEnd = Math.min(...c.record.map((r) => r.t1));
  const runs = [];
  const judges = [];
  const settles = [];
  const courses = [];
  const idles = [];
  let retires = 0;
  for (const [pid, evs] of Object.entries(logs)) {
    let k = 0;
    for (const e of evs) {
      if (e.e === 'run') {
        const w = write.get(`${pid}:${e.call}`);
        runs.push({
          pid: Number(pid),
          k: k++,
          call: e.call,
          t: e.t,
          wait: w === undefined ? Number.NaN : e.t - w,
          w,
        });
      } else if (e.e === 'judge') judges.push({ pid: Number(pid), k: k - 1, ...e });
      else if (e.e === 'settled') settles.push(e);
      else if (e.e === 'course') courses.push(e);
      else if (e.e === 'idle') idles.push({ pid: Number(pid), ...e });
      else if (e.e === 'retire') retires++;
    }
  }
  // Colds: first run on a worker spawned after the start (the start's workers are cold by construction).
  const starters = new Set(c.workers.filter((w) => w.spawned < startEnd).map((w) => w.pid));
  starters.add(firstPid);
  const colds = runs.filter((r) => r.k === 0 && !starters.has(r.pid)).length;
  const n = c.record.length;
  // A worker's first request waits for its start: that is its cold, not a wait.
  // Requests written before the first call ended queue behind the template's bytes on a starting worker: start-up, not counted.
  const counted = runs.filter((r) => r.k > 0 && r.w > startEnd);
  const waits = counted.filter((r) => r.wait >= 50);
  const shortWaits = counted.filter((r) => r.wait >= 2 && r.wait < 50);
  const own = judges.map((j) => j.own / MiB);
  // What stays: the least own read in the 150 ms course after a judgement (or the read itself).
  const courseOf = new Map(courses.map((x) => [x.call, x]));
  const stays = judges.map((j) => {
    const cr = courseOf.get(j.call);
    return Math.min(j.own / MiB, ...(cr ? cr.c.map((x) => x[1]) : []));
  });
  // Of judgements over a line L: freed under L within 10/20/50/100 ms (the course's reads), and what is never under L in 150 ms.
  const freedWithin = (L) => {
    const over = judges.filter((j) => j.own / MiB > L);
    const res = { over: over.length, within: {}, unseen: 0 };
    for (const b of [5, 10, 20, 50, 100, 150]) res.within[b] = 0;
    for (const j of over) {
      const cr = courseOf.get(j.call);
      const at = cr?.c.find((x) => x[1] <= L)?.[0];
      // The course stops at the next request: a judgement whose course ended early and never went under L is unseen.
      const end = cr?.c.at(-1)?.[0] ?? 0;
      if (at === undefined && end < 100) res.unseen++;
      for (const b of Object.keys(res.within))
        if (at !== undefined && at <= Number(b)) res.within[b]++;
    }
    return res;
  };
  // One call at a time: each consumer call is the one request written inside it; its class by that request.
  const cls = {};
  if (c.conc === 1) {
    const byW = [...runs].sort((a, b) => a.w - b.w);
    let j = 0;
    for (const r of c.record.slice(1)) {
      while (j < byW.length && byW[j].w < r.t0) j++;
      const run = byW[j];
      if (!run || run.w > r.t1) continue;
      const k = run.k === 0 ? 'cold' : run.wait >= 50 ? 'wait' : run.wait >= 2 ? 'short' : 'plain';
      cls[r.row] ??= {};
      cls[r.row][k] ??= [];
      cls[r.row][k].push(r.t1 - r.t0);
    }
  }
  const classes = Object.fromEntries(
    Object.entries(cls).map(([row, ks]) => [
      row,
      Object.fromEntries(
        Object.entries(ks).map(([k, xs]) => [k, { n: xs.length, median: med(xs) }]),
      ),
    ]),
  );
  const byRow = {};
  for (const r of c.record.slice(1)) {
    byRow[r.row] ??= [];
    byRow[r.row].push(r.t1 - r.t0);
  }
  // Each judgement's own by call index on its worker (worker life), and the worker's peak.
  const lifeBins = [1, 5, 10, 20, 50, 100, 200, 400, 1e9];
  const byLife = lifeBins.slice(0, -1).map((lo, i) => {
    const xs = judges
      .filter((j) => j.k + 1 >= lo && j.k + 1 < lifeBins[i + 1])
      .map((j) => j.own / MiB);
    return {
      from: lo,
      to: lifeBins[i + 1] - 1,
      n: xs.length,
      median: med(xs),
      p90: q(xs, 0.9),
      max: Math.max(...xs),
    };
  });
  const lives = Object.entries(logs).map(([pid, evs]) => evs.filter((e) => e.e === 'run').length);
  const mi = (key) => judges.map((j) => j.mi?.[key] / MiB).filter((x) => !Number.isNaN(x));
  const lastMi = courses.map((x) => x.mi);
  return {
    dir,
    seq: c.seq,
    conc: c.conc,
    n,
    bad: c.record.filter((r) => !r.ok).length,
    workers: c.workers.length,
    retires,
    // From the consumer's side (every build, `plain` too): retire frames read on fd 3, workers spawned after the start.
    retireFrames: c.workers.filter((w) => w.retireFrame !== undefined).length,
    lateSpawns: c.workers.filter((w) => !starters.has(w.pid)).length,
    cpuMsPerCall: (10 * c.workers.reduce((a, w) => a + (w.cpu ?? 0), 0)) / n,
    overlapMs: rss.overlapMs,
    per1000: {
      retires: (1000 * retires) / n,
      waits: (1000 * waits.length) / n,
      colds: (1000 * colds) / n,
      shortWaits: (1000 * shortWaits.length) / n,
    },
    waitsMs: {
      n: waits.length,
      median: med(waits.map((r) => r.wait)),
      min: Math.min(...waits.map((r) => r.wait)),
      max: Math.max(...waits.map((r) => r.wait)),
    },
    shortWaitMs: {
      n: shortWaits.length,
      median: med(shortWaits.map((r) => r.wait)),
      max: Math.max(...shortWaits.map((r) => r.wait)),
    },
    judgeOwn: { n: own.length, median: med(own), p90: q(own, 0.9), max: Math.max(...own) },
    stays: { median: med(stays), p90: q(stays, 0.9), max: Math.max(...stays) },
    byLife,
    lives,
    settles: {
      n: settles.length,
      over: settles.filter((s) => s.over).length,
      waited: settles.map((s) => Math.round(s.waited * 10) / 10),
    },
    freed: Object.fromEntries([256, 288, 320, 384].map((L) => [L, freedWithin(L)])),
    glibcAtJudge: {
      arena: med(mi('arena')),
      free: med(mi('fordblks')),
      used: med(mi('uordblks')),
      mmapped: med(mi('hblkhd')),
      v8own: med(mi('v8phys')),
      narenas: med(judges.map((j) => j.mi?.narenas)),
    },
    glibcAfter: {
      arena: med(lastMi.map((m) => m.arena / MiB)),
      free: med(lastMi.map((m) => m.fordblks / MiB)),
      used: med(lastMi.map((m) => m.uordblks / MiB)),
      mmapped: med(lastMi.map((m) => m.hblkhd / MiB)),
    },
    peakWorker: Math.max(...Object.values(rss.peak)) / MiB,
    peakTotal: rss.totalPeak / MiB,
    e2e: Object.fromEntries(
      Object.entries(byRow).map(([k, xs]) => [
        k,
        { n: xs.length, median: med(xs), mean: mean(xs) },
      ]),
    ),
    classes,
    meanCall: mean(c.record.slice(1).map((r) => r.t1 - r.t0)),
    wall: (c.t11 - c.t00) / 1000,
    idles: idles.map((x) => ({
      pid: x.pid,
      dt: Math.round((x.t - c.t11) / 100) / 10,
      own: x.own / MiB,
      free: x.mi.fordblks / MiB,
      arena: x.mi.arena / MiB,
      mmapped: x.mi.hblkhd / MiB,
    })),
    smaps: smaps.map((s) => ({
      at: s.at,
      pid: s.pid,
      ...Object.fromEntries(Object.entries(s.kinds).map(([k, v]) => [k, Math.round(v / MiB)])),
    })),
  };
}

// The plan's block dirs as plan.mjs recorded them. None, one failed, or fewer than planned (`of`; the archived holds
// predate it): throws, there is no table.
export function planned(out) {
  const plan = readFileSync(join(out, 'blocks.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const failed = plan.filter((b) => b.status !== 0).map((b) => b.block);
  const of = plan[0]?.of ?? plan.length;
  if (plan.length === 0 || failed.length > 0 || plan.length < of)
    throw new Error(
      `${out}: ${plan.length} of ${of} blocks, failed: ${failed.join(' ') || 'none'}`,
    );
  return plan.map((b) => basename(b.dir));
}

if (process.argv[1]?.endsWith('analyze.mjs')) {
  const out = process.argv[2];
  const res = planned(out).map((d) => block(join(out, d)));
  if (process.argv.includes('--json')) console.log(JSON.stringify(res, null, 1));
  else {
    const f = (x) => (Number.isFinite(x) ? (Math.abs(x) < 10 ? x.toFixed(1) : x.toFixed(0)) : '—');
    console.log(
      '| block | n | workers | retire / wait / cold per 1000 | waits ms med [min–max] | short waits /1000 | own at judgement med / p90 / max | what stays med / p90 / max | peak worker / pool MiB | mean call ms |',
    );
    console.log('|---|---:|---:|---|---|---:|---|---|---|---:|');
    for (const r of res)
      console.log(
        `| ${r.dir.split('/').pop()} | ${r.n}${r.bad ? ` (${r.bad} bad)` : ''} | ${r.workers} | ${f(r.per1000.retires)} / ${f(r.per1000.waits)} / ${f(r.per1000.colds)} | ${f(r.waitsMs.median)} [${f(r.waitsMs.min)}–${f(r.waitsMs.max)}] | ${f(r.per1000.shortWaits)} | ${f(r.judgeOwn.median)} / ${f(r.judgeOwn.p90)} / ${f(r.judgeOwn.max)} | ${f(r.stays.median)} / ${f(r.stays.p90)} / ${f(r.stays.max)} | ${f(r.peakWorker)} / ${f(r.peakTotal)} | ${f(r.meanCall)} |`,
      );
  }
}
