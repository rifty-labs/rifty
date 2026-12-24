#!/usr/bin/env node
// Where one warm sandbox `exec` over the four-library template spends its time (README.md here).
//   node probe.mjs [--n 30] [--levels plain,light,full] [--cycles 2] [--warm 2] [--node-n 30]
//                  [--rows a,b] [--max-load 20] [--out DIR] --artifact template.tar.gz
//   node probe.mjs --from DIR     the tables again from a run's raw output (no run)
// Per level, `cycles` consumer processes of n/cycles rounds each, levels alternating (plain,
// light, full, plain, …); then the Node reference. Prints one table for people and one JSON block.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, loadavg, platform, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PHASES, REQUIRE_CATEGORIES, aggregate, stats } from './analyze.mjs';
import { nodeReference } from './node-ref.mjs';
import { ROWS } from './rows.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
};
const here = fileURLToPath(new URL('.', import.meta.url));
const repo = join(here, '../../../../..');
const pkg = join(repo, 'packages/isolate-host');
const n = Number(arg('--n', 30));
const cycles = Number(arg('--cycles', 2));
const warm = Number(arg('--warm', 2));
const nodeN = Number(arg('--node-n', n));
const levels = arg('--levels', 'plain,light,full').split(',');
const rowNames = arg('--rows', ROWS.map((r) => r.name).join(',')).split(',');
const maxLoad = Number(arg('--max-load', 20));
const from = arg('--from');
const out = from ?? arg('--out', join(tmpdir(), `exec-phase-breakdown-${Date.now()}`));
const artifact = arg('--artifact');
if (artifact === undefined && from === undefined)
  throw new Error('--artifact <template.tar.gz> (README: make-template)');
mkdirSync(out, { recursive: true });
if (process.version !== 'v24.16.0')
  console.warn(`warning: Node ${process.version}, the reference is v24.16.0`);

const git = (...a) => {
  try {
    return execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
};
const guest = readFileSync(join(pkg, 'dist/guest.js'));
const ivmPkg = JSON.parse(readFileSync(join(pkg, 'node_modules/isolated-vm/package.json'), 'utf8'));
const env =
  from !== undefined
    ? JSON.parse(readFileSync(join(from, 'result.json'), 'utf8')).env
    : {
        platform: platform(),
        arch: arch(),
        release: release(),
        cpu: cpus()[0]?.model,
        cpus: cpus().length,
        memGiB: Math.round(totalmem() / 2 ** 30),
        node: process.version,
        isolatedVm: ivmPkg.version,
        commit: git('rev-parse', 'HEAD'),
        dirty: (git('status', '--porcelain', '--untracked-files=no') ?? '') !== '',
        guestJs: {
          bytes: guest.byteLength,
          sha256: createHash('sha256').update(guest).digest('hex').slice(0, 16),
        },
        artifact: { bytes: artifact === undefined ? 0 : readFileSync(artifact).byteLength },
        n,
        cycles,
        warm,
        nodeN,
        levels,
        date: new Date().toISOString(),
      };

const waitLoad = () => {
  const t0 = Date.now();
  while (loadavg()[0] > maxLoad) {
    if (Date.now() - t0 > 15 * 60_000)
      throw new Error(`load ${loadavg()[0]} > ${maxLoad} for 15 min`);
    spawnSync('sleep', ['10']);
  }
  return loadavg()[0];
};

const runs = Object.fromEntries(levels.map((l) => [l, []]));
const loads = [];
for (let c = 0; c < cycles && from !== undefined; c++)
  for (const level of levels) {
    const run = JSON.parse(readFileSync(join(from, `${level}-${c}`, 'execs.json'), 'utf8'));
    loads.push({ level, cycle: c, before: run.load[0], after: run.load[1], took: run.took });
    runs[level].push(run);
  }
for (let c = 0; c < cycles && from === undefined; c++) {
  for (const level of levels) {
    const dir = join(out, `${level}-${c}`);
    mkdirSync(dir, { recursive: true });
    const load = waitLoad();
    const k = Math.ceil(n / cycles);
    process.stderr.write(
      `${level} cycle ${c + 1}/${cycles}: ${k} rounds, load ${load.toFixed(1)}\n`,
    );
    const r = spawnSync(
      process.execPath,
      [
        join(here, 'consumer.mjs'),
        '--pkg',
        pkg,
        '--out',
        dir,
        '--level',
        level,
        '--n',
        String(k),
        '--warm',
        String(warm),
        '--artifact',
        artifact,
        '--rows',
        rowNames.join(','),
      ],
      { stdio: ['ignore', 'inherit', 'inherit'] },
    );
    if (r.status !== 0) throw new Error(`consumer ${level} cycle ${c} failed`);
    const run = JSON.parse(readFileSync(join(dir, 'execs.json'), 'utf8'));
    loads.push({ level, cycle: c, before: run.load[0], after: run.load[1], took: run.took });
    runs[level].push(run);
  }
}

let nodeRef = {};
let nodeLoad0 = loadavg();
let nodeLoad1 = nodeLoad0;
// A run before node-ref.json was kept: its result.json's Node stats as they were.
const previous =
  from === undefined ? undefined : JSON.parse(readFileSync(join(from, 'result.json'), 'utf8'));
if (from !== undefined && existsSync(join(from, 'node-ref.json')))
  ({ nodeRef, nodeLoad0, nodeLoad1 } = JSON.parse(
    readFileSync(join(from, 'node-ref.json'), 'utf8'),
  ));
else if (from !== undefined) [nodeLoad0, nodeLoad1] = previous.nodeLoad;
else {
  process.stderr.write(`node reference: ${nodeN} fresh processes per row\n`);
  for (const name of rowNames)
    nodeRef[name] = nodeReference(
      pkg,
      ROWS.find((r) => r.name === name),
      nodeN,
      out,
    );
  nodeLoad1 = loadavg();
  writeFileSync(join(out, 'node-ref.json'), JSON.stringify({ nodeRef, nodeLoad0, nodeLoad1 }));
}

// ---- aggregate ----
const merged = {};
for (const level of levels) {
  const rows = {};
  for (const run of runs[level]) {
    for (const [row, a] of Object.entries(aggregate(run))) {
      rows[row] ??= { e2e: [], warmE2e: [], items: [], dropped: [], cold: 0 };
      const m = rows[row];
      m.e2e.push(...a.e2e);
      m.warmE2e.push(...a.warmE2e);
      m.items.push(...a.items);
      m.dropped.push(...a.dropped);
      m.cold += a.cold;
    }
  }
  merged[level] = rows;
}
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const result = { env, loads, nodeLoad: [nodeLoad0, nodeLoad1], rows: {} };
const breakdownLevel = levels.includes('light') ? 'light' : levels.find((l) => l !== 'plain');
for (const name of rowNames) {
  const row = { e2e: {}, phases: {}, require: {}, node: {} };
  for (const level of levels) {
    const m = merged[level][name];
    row.e2e[level] = {
      all: stats(m.e2e),
      warm: stats(m.warmE2e),
      cold: m.cold,
      dropped: m.dropped.length,
    };
  }
  for (const level of levels.filter((l) => l !== 'plain')) {
    // Warm calls only: a call on a worker that compiled the bundle cold, or spawned, is apart.
    const items = merged[level][name].items.filter((i) => !i.cold && i.phases['c.spawn'] === 0);
    const meanE2e = mean(items.map((i) => i.e2e));
    const ph = {};
    for (const [key] of PHASES) {
      const xs = items.map((i) => i.phases[key]).filter((x) => x !== undefined);
      if (xs.length === 0) continue;
      ph[key] = { ...stats(xs), share: mean(xs) / meanE2e };
    }
    ph.e2e = { ...stats(items.map((i) => i.e2e)), share: 1 };
    const cpu = (k) => stats(items.map((i) => i.isolateCpu[k]).filter((x) => x !== undefined));
    const wall = (k) => stats(items.map((i) => i.isolateWall[k]).filter((x) => x !== undefined));
    ph.isolate = {
      runCpu: cpu('run'),
      runWall: wall('run'),
      restoreCpu: cpu('restore'),
      snapshotCpu: cpu('snapshot'),
      bootCpu: cpu('boot'),
    };
    row.phases[level] = ph;
    // Require roots: per root, per category: ms, count, bytes (medians over calls).
    const roots = {};
    for (const it of items) for (const root of Object.keys(it.roots ?? {})) roots[root] = true;
    const req = {};
    for (const root of Object.keys(roots)) {
      const cats = {};
      const keys = new Set(items.flatMap((i) => Object.keys(i.roots?.[root] ?? {})));
      for (const cat of keys) {
        const v = items.map((i) => i.roots?.[root]?.[cat] ?? [0, 0, 0]);
        cats[cat] = {
          ms: stats(v.map((x) => x[0])).median,
          meanMs: mean(v.map((x) => x[0])),
          count: stats(v.map((x) => x[1])).median,
          bytes: stats(v.map((x) => x[2])).median,
        };
      }
      const totals = items.map((i) =>
        Object.entries(i.roots?.[root] ?? {})
          .filter(([c]) => !c.startsWith('fs.'))
          .reduce((a, [, x]) => a + x[0], 0),
      );
      req[root] = { total: stats(totals), cats };
    }
    row.require[level] = req;
  }
  const nr = nodeRef[name];
  if (nr === undefined) {
    row.node = previous.rows[name].node;
    result.rows[name] = row;
    continue;
  }
  row.node = {
    freshRequire: stats(nr.fresh.map((f) => f.require)),
    freshWall: stats(nr.fresh.map((f) => f.wall)),
    ...(nr.fresh[0]?.work !== undefined ? { freshWork: stats(nr.fresh.map((f) => f.work)) } : {}),
    ...(nr.warm
      ? {
          warmRequire: stats(nr.warm.warm),
          firstInWarmProcess: nr.warm.first,
          warmMethod: 'require.cache cleared, same process',
        }
      : {}),
  };
  result.rows[name] = row;
}
writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 1));

// ---- print ----
const f = (x) => (x === undefined || Number.isNaN(x) ? '—' : x < 10 ? x.toFixed(1) : x.toFixed(0));
const pct = (x) => `${(x * 100).toFixed(0)}%`;
const short = (name) => name.replace('require ', 'req ').replace(/ \(.*\)/, '');
const table = (head, lines) => {
  const widths = head.map((h, i) => Math.max(h.length, ...lines.map((l) => String(l[i]).length)));
  const fmt = (l) =>
    `| ${l.map((c, i) => (i === 0 ? String(c).padEnd(widths[i]) : String(c).padStart(widths[i]))).join(' | ')} |`;
  return [
    fmt(head),
    `|${widths.map((w, i) => (i === 0 ? '-'.repeat(w + 2) : `${'-'.repeat(w + 1)}:`)).join('|')}|`,
    ...lines.map(fmt),
  ].join('\n');
};
console.log(
  `\n## exec phase breakdown — ${env.platform} ${env.arch}, ${env.cpu} ×${env.cpus}, Node ${env.node}, isolated-vm ${env.isolatedVm}`,
);
console.log(
  `commit ${env.commit}${env.dirty ? ' (dirty)' : ''}, guest.js ${env.guestJs.bytes} B, n ${n} per row per level (${cycles} cycles), load1 ${loads.map((l) => l.before[0].toFixed(1)).join('/')} at block starts\n`,
);
console.log('### e2e `exec` latency, ms: median [p10–p90] (warm calls; cold/spawned apart)\n');
console.log(
  table(
    ['row', ...levels, ...levels.filter((l) => l !== 'plain').map((l) => `${l} vs plain`)],
    rowNames.map((name) => {
      const e = result.rows[name].e2e;
      const cell = (l) =>
        `${f(e[l].warm.median)} [${f(e[l].warm.p10)}–${f(e[l].warm.p90)}]${e[l].cold ? ` +${e[l].cold} cold` : ''}`;
      return [
        name,
        ...levels.map(cell),
        ...levels
          .filter((l) => l !== 'plain')
          .map((l) =>
            e.plain
              ? `${f(e[l].warm.median - e.plain.warm.median)} (${pct(e[l].warm.median / e.plain.warm.median - 1)})`
              : '—',
          ),
      ];
    }),
  ),
);
console.log(`\n### phases (${breakdownLevel} level), ms median (share of mean e2e)\n`);
console.log(
  table(
    ['phase', ...rowNames.map(short)],
    [...PHASES, ['e2e', 'e2e (instrumented)']].map(([key, label]) => [
      label,
      ...rowNames.map((name) => {
        const p = result.rows[name].phases[breakdownLevel]?.[key];
        return p === undefined ? '—' : `${f(p.median)} (${pct(p.share)})`;
      }),
    ]),
  ),
);
const libs = rowNames.filter((r) => r.startsWith('require '));
for (const level of levels.filter((l) => l === 'light' || l === 'full')) {
  console.log(
    `\n### one \`require(lib)\` inside the guest (${level} level): own ms, median / count${level === 'full' ? ' (fs: layered FS methods)' : ''}\n`,
  );
  const cats = [...REQUIRE_CATEGORIES.filter((c) => level === 'full' || c !== 'fs')];
  console.log(
    table(
      ['category', ...libs.map((r) => r.slice(8))],
      [
        ...cats.map((cat) => [
          cat,
          ...libs.map((r) => {
            const c = result.rows[r].require[level]?.[r.slice(8)]?.cats[cat];
            return c ? `${f(c.ms)} / ${c.count}` : '—';
          }),
        ]),
        ['total', ...libs.map((r) => f(result.rows[r].require[level]?.[r.slice(8)]?.total.median))],
        [
          'module bytes read',
          ...libs.map(
            (r) => `${f(result.rows[r].require[level]?.[r.slice(8)]?.cats.read?.bytes / 1024)} KiB`,
          ),
        ],
        ...(level === 'full'
          ? [
              [
                'fs calls',
                ...libs.map((r) => {
                  const cats2 = result.rows[r].require.full?.[r.slice(8)]?.cats ?? {};
                  return Object.entries(cats2)
                    .filter(([k]) => k.startsWith('fs.'))
                    .reduce((a, [, v]) => a + v.count, 0);
                }),
              ],
            ]
          : []),
      ],
    ),
  );
}
console.log('\n### real Node, same programs: ms median [p10–p90]\n');
console.log(
  table(
    [
      'row',
      'Node fresh: require',
      'Node fresh: work',
      'Node fresh: process wall',
      'Node warm require',
      `rifty require (${breakdownLevel})`,
      'rifty e2e (plain)',
    ],
    rowNames.map((name) => {
      const r = result.rows[name];
      const s = (x) => (x ? `${f(x.median)} [${f(x.p10)}–${f(x.p90)}]` : '—');
      const lib = ROWS.find((x) => x.name === name).lib;
      return [
        name,
        s(r.node.freshRequire),
        s(r.node.freshWork),
        s(r.node.freshWall),
        s(r.node.warmRequire),
        lib ? f(r.require[breakdownLevel]?.[lib]?.total.median) : '—',
        r.e2e.plain ? f(r.e2e.plain.warm.median) : '—',
      ];
    }),
  ),
);
console.log('\n--- JSON ---');
console.log(JSON.stringify(result));
console.log('--- /JSON ---');
console.error(`raw: ${out}`);
