import { describe, expect, it } from 'vitest';
import { attributeBytes, sourceGroup } from './no-coi-build-bundle.mjs';
import { accountBytes, distDifferences, renderReport } from './no-coi-build-report.mjs';

const file = (
  min: number,
  gzip: number,
  group: string,
  runner = false,
  type = 'text/javascript',
) => ({
  type,
  body: Buffer.alloc(min),
  gzip: Buffer.alloc(gzip),
  runner,
  groups: () => ({ [group]: min }),
});

describe('no-COI build bench accounting', () => {
  it('names a byte by where its source lives', () => {
    expect(
      [
        'packages/runtime-js/src/builtins/fetch/generated/classes.js',
        'packages/runtime-js/src/builtins/fs.ts',
        'packages/runtime-js/src/module-loader/loader.ts',
        'packages/vfs/src/index.ts',
        'node_modules/.pnpm/acorn@8.15.0/node_modules/acorn/dist/acorn.mjs',
        'node_modules/.pnpm/@jitl+x@1/node_modules/@jitl/x/index.mjs',
        null,
      ].map(sourceGroup),
    ).toEqual([
      'builtin:fetch',
      'builtin:fs',
      'runtime-js/module-loader',
      'vfs',
      'npm:acorn',
      'npm:@jitl/x',
      '(bundler)',
    ]);
  });

  it('puts every byte in one group, multi-byte characters and newlines included', () => {
    // Columns 0–1 → a.ts, 2.. → b.ts; the second line has no mapping.
    const map = { version: 3, names: [], sources: ['a.ts', 'b.ts'], mappings: 'AAAA,ECAA' };
    const text = 'xyé😀\nz';
    const groups = attributeBytes(text, map, (source: string | null) => source ?? 'none');
    expect(groups).toEqual({ 'a.ts': 2, 'b.ts': 6, none: 2 });
    expect(Object.values(groups).reduce((sum, bytes) => sum + bytes, 0)).toBe(
      Buffer.byteLength(text),
    );
  });

  it('counts a file once, for the realm that runs it, and the child’s cache hits apart', () => {
    const files = new Map([
      ['/page/page.js', file(100, 10, 'sdk')],
      ['/worker/worker.js', file(1000, 100, 'kernel')],
      ['/worker/late.js', file(50, 5, 'npm-client')],
      ['/child/child.js', file(30, 3, 'child')],
      ['/worker/runner.js', file(400, 40, 'module-loader', true)],
    ]);
    const rifty = (path: string) => ({ kind: 'rifty', path });
    // What runs a program is asked for beside opening: ready never awaits it (ADR-0620).
    const beforeReady = [
      rifty('/page/page.js'),
      rifty('/worker/worker.js'),
      rifty('/worker/runner.js'),
    ];
    const counted = accountBytes(
      {
        beforeReady,
        untilBuilt: [
          ...beforeReady,
          { kind: 'npm', path: 'vite/-/vite-7.3.6.tgz', bytes: 7 },
          { kind: 'npm', path: 'esbuild-wasm', bytes: 1000 },
          { kind: 'snapshot', path: '/snapshot/a.tar.gz', bytes: 9 },
          rifty('/worker/late.js'),
          rifty('/child/child.js'),
        ],
        loaded: {
          page: new Set(['/page/page.js', '/worker/worker.js', '/child/child.js']), // Chromium
          worker: new Set(['/worker/worker.js', '/worker/late.js', '/worker/runner.js']),
          child: new Set(['/worker/worker.js', '/child/child.js', '/__rifty_sync_fs/1']),
          sw: new Set(),
        },
      },
      files,
    );
    expect(counted.bytes.startSet.total).toMatchObject({ min: 1100, gzip: 110 });
    expect(counted.bytes.startSet.page).toMatchObject({ min: 100, gzip: 10 });
    expect(counted.bytes.untilBuilt.worker).toMatchObject({ min: 1450, gzip: 145 });
    expect(counted.bytes.untilBuilt.child).toMatchObject({ min: 30, gzip: 3 });
    expect(counted.childLoads).toMatchObject({ min: 1030, gzip: 103 });
    expect(counted.groups.untilBuilt).toEqual({
      'page sdk': 100,
      'worker kernel': 1000,
      'worker npm-client': 50,
      'worker module-loader': 400,
      'child child': 30,
    });
    expect(counted.npm).toEqual({ requests: 2, tarballBytes: 7 });
    expect(counted.snapshotBytes).toBe(9);
  });

  it('counts a file that is not JS in the stage it is fetched in, apart from the JS', () => {
    const wasm = (min: number, gzip: number, name: string) =>
      file(min, gzip, `file:${name}`, false, 'application/wasm');
    const files = new Map([
      ['/page/page.js', file(100, 10, 'sdk')],
      ['/worker/worker.js', file(1000, 100, 'kernel')],
      ['/worker/early.wasm', wasm(20, 2, 'early.wasm')],
      ['/worker/zlib.wasm', wasm(63, 26, 'zlib.wasm')],
    ]);
    const rifty = (path: string) => ({ kind: 'rifty', path });
    const beforeReady = [
      rifty('/page/page.js'),
      rifty('/worker/worker.js'),
      rifty('/worker/early.wasm'),
    ];
    const counted = accountBytes(
      {
        beforeReady,
        // The first compression of the build reads zlib.wasm; a child's read revalidates it: a 304, unlogged.
        untilBuilt: [...beforeReady, rifty('/worker/zlib.wasm')],
        loaded: {
          page: new Set(['/page/page.js', '/worker/worker.js']),
          worker: new Set(['/worker/worker.js', '/worker/early.wasm', '/worker/zlib.wasm']),
          child: new Set(['/worker/zlib.wasm']),
          sw: new Set(),
        },
      },
      files,
    );
    expect(counted.bytes.startSet).toMatchObject({
      total: { min: 1120, gzip: 112 },
      js: { min: 1100, gzip: 110, files: ['/page/page.js', '/worker/worker.js'] },
      nonJs: { min: 20, gzip: 2, files: ['/worker/early.wasm'] },
      worker: { min: 1020, gzip: 102 },
    });
    expect(counted.bytes.untilBuilt).toMatchObject({
      total: { min: 1183, gzip: 138 },
      js: { min: 1100, gzip: 110 },
      nonJs: { min: 83, gzip: 28, files: ['/worker/early.wasm', '/worker/zlib.wasm'] },
      worker: { min: 1083, gzip: 128 },
    });
    expect(counted.childLoads).toMatchObject({ min: 63, gzip: 26 });
    expect(counted.groups.untilBuilt).toMatchObject({
      'worker file:early.wasm': 20,
      'worker file:zlib.wasm': 63,
    });
  });

  it('reports a dist file that differs, is missing or is extra', () => {
    const b64 = (text: string) => Buffer.from(text).toString('base64');
    expect(
      distDifferences(
        { same: b64('1'), changed: b64('22'), missing: b64('3') },
        { same: b64('1'), changed: b64('2'), extra: b64('4444') },
      ),
    ).toEqual([
      { path: 'changed', node: 2, rifty: 1 },
      { path: 'extra', node: null, rifty: 4 },
      { path: 'missing', node: 1, rifty: null },
    ]);
  });

  const result = (worker: number, buildMs: number[], more: object = {}, route = 'install') => {
    const sized = (min: number) => ({ min, gzip: min / 10, files: [] });
    const phase = {
      total: sized(worker),
      page: sized(0),
      worker: sized(worker),
      child: sized(0),
      sw: sized(0),
    };
    const heap = {
      page: { jsHeap: 1, backing: 1 },
      worker: { jsHeap: 1, backing: 1 },
    };
    const groups = { 'worker vm': worker, 'worker fs': 5 };
    const storage = {
      bytes: { beforeReady: phase, untilBuilt: phase },
      childLoads: sized(0),
      groups: { beforeReady: groups, untilBuilt: groups },
      npm: { requests: 0, tarballBytes: 0 },
      snapshotBytes: route === 'snapshot' ? 21_000_000 : 0,
      esbuild: { node: '0.28.2', rifty: '0.28.0' },
      dist: [],
      samples: {
        localhost: buildMs.map((ms) => ({
          time: { bootMs: 1, [route === 'install' ? 'installMs' : 'applyMs']: 1, buildMs: ms },
          memory: { afterBoot: heap, afterBuild: heap },
        })),
      },
    };
    return {
      gitSha: '0123456789abcdef',
      dirty: false,
      scenarioSha256: 'scenario',
      networks: {},
      environment: {},
      snapshot: {
        templateId: 'no-coi-build',
        snapshotId: 'sha256:00',
        profile: 'frozen',
        encoding: 'gzip',
        bytes: 21_000_000,
      },
      scenarios: {
        [`${route} · memory`]: storage,
        [`${route} · opfs`]: { ...storage, ...more },
      },
    };
  };

  it('compares two results, and refuses two scenarios', () => {
    const report = renderReport(result(200_000, [100, 102, 104]), result(150_000, [110, 112, 114]));
    expect(report).toContain(
      '| install · memory · startSet · worker · min KB | 200.0 | 150.0 | -50.0 | -25.0 |',
    );
    expect(report).toContain(
      '| install · memory · localhost · buildMs | 102 (100–104) | 112 (110–114) | +10 | +9.8 |',
    );
    expect(report).toContain('| worker vm | 200000 | 150000 | -50000 | 200000 | 150000 | -50000 |');
    expect(report).not.toContain('worker fs');
    expect(() =>
      renderReport(result(1, [1]), { ...result(1, [1]), scenarioSha256: 'another' }),
    ).toThrow('not comparable: scenarioSha256 differs');
  });

  it('compares only bytes with a file that holds no timed runs', () => {
    const report = renderReport(result(200_000, []), result(150_000, [1, 2]));
    expect(report).toContain('| install · memory · untilBuilt · total · min KB | 200.0 | 150.0 |');
    expect(report).not.toMatch(/Ms|jsHeap/u);
    expect(renderReport(result(1, [1, 2]), result(1, []))).not.toMatch(/Ms|jsHeap/u);
  });

  it('gives no difference where the runs of both sides overlap', () => {
    const report = renderReport(result(1, [100, 200, 300]), result(1, [90, 120, 210]));
    expect(report).toContain(
      '| install · memory · localhost · buildMs | 200 (100–300) | 120 (90–210) | within spread |  |',
    );
  });

  it('names the two esbuilds and every dist file unlike Node’s, per storage', () => {
    const dist = [{ path: 'assets/a.js', node: 14, rifty: null }];
    const base = result(1, [1]);
    const report = renderReport(base, result(1, [1], { dist }));
    expect(report).toContain('esbuild: Node 0.28.2, rifty 0.28.0');
    expect(report).toContain('head · install · opfs · dist/assets/a.js: Node 14 B, rifty absent');
    expect(renderReport(base)).not.toContain('dist/assets');
  });

  it('names each route’s steps and the snapshot, apart from rifty’s bytes', () => {
    const report = renderReport(result(1, [1], {}, 'snapshot'));
    expect(report).toContain('snapshot: no-coi-build sha256:00, frozen, gzip 21000.0 KB');
    expect(report).toContain('| snapshot · memory · localhost · applyMs | 1 (1–1) |');
    expect(report).toContain('| snapshot · opfs · dependency snapshot · KB | 21000.0 |');
    expect(report).not.toContain('installMs');
  });

  it('gives the bytes on the wire by ready per network, beside the start set', () => {
    const base = result(1, [1]);
    const opfs = base.scenarios['install · opfs'];
    const samples = {
      localhost: opfs.samples.localhost.map((sample) => ({ ...sample, sentByReady: 548_000 })),
    };
    const report = renderReport({
      ...base,
      scenarios: { ...base.scenarios, 'install · opfs': { ...opfs, samples } },
    });
    expect(report).toContain(
      '| install · opfs · localhost · sent by ready · gzip KB | 548.0 (548.0–548.0) |',
    );
    expect(report).not.toContain('install · memory · localhost · sent by ready');
  });

  it('reads a schema 1 file as the install route', () => {
    const { scenarios, snapshot: _snapshot, ...rest } = result(200_000, [100]);
    const v1 = {
      ...rest,
      storages: { memory: scenarios['install · memory'], opfs: scenarios['install · opfs'] },
    };
    const report = renderReport(v1, result(150_000, [100]));
    expect(report).toContain(
      '| install · memory · startSet · worker · min KB | 200.0 | 150.0 | -50.0 | -25.0 |',
    );
    // The first schema 1 files (pre-epic, 72ca5423a) record no esbuild.
    const { esbuild: _esbuild, ...noEsbuild } = scenarios['install · memory'];
    const oldest = { ...v1, storages: { memory: noEsbuild, opfs: noEsbuild } };
    expect(renderReport(oldest, result(150_000, [100]))).toContain(
      'base · install · memory · esbuild: not recorded',
    );
  });

  it('shows the JS and the non-JS files apart; a file before schema 4 holds JS only', () => {
    const before = result(200_000, []);
    const sized = (min: number) => ({ min, gzip: min / 10, files: [] });
    const phase = {
      total: sized(190_000),
      js: sized(165_000),
      nonJs: sized(25_000),
      page: sized(0),
      worker: sized(190_000),
      child: sized(0),
      sw: sized(0),
    };
    const memory = before.scenarios['install · memory'];
    const after = {
      ...before,
      scenarios: {
        ...before.scenarios,
        'install · memory': { ...memory, bytes: { startSet: phase, untilBuilt: phase } },
      },
    };
    const report = renderReport(before, after);
    expect(report).toContain(
      '| install · memory · untilBuilt · JS · min KB | 200.0 | 165.0 | -35.0 | -17.5 |',
    );
    expect(report).toContain(
      '| install · memory · untilBuilt · non-JS · min KB | 0.0 | 25.0 | +25.0 |  |',
    );
    expect(report).toContain('| install · memory · untilBuilt · total · min KB | 200.0 | 190.0 |');
    expect(renderReport(before)).toContain(
      '| install · opfs · startSet · non-JS · gzip KB | 0.0 |',
    );
  });

  it('names a scenario one side lacks, and compares none of its groups', () => {
    const install = result(1, [1]);
    const snapshot = result(1, [1], {}, 'snapshot');
    const head = { ...snapshot, scenarios: { ...install.scenarios, ...snapshot.scenarios } };
    const report = renderReport(install, head);
    expect(report).toContain('snapshot · memory: head only');
    expect(report).not.toContain('snapshot · memory · min bytes by source group');
    expect(report).toContain('install · memory · min bytes by source group');
  });

  it('lists the source groups of each scenario', () => {
    const groups = { 'worker vm': 1, 'worker opfs': 7 };
    const head = result(1, [1], { groups: { beforeReady: groups, untilBuilt: groups } });
    const report = renderReport(result(1, [1]), head);
    expect(report).toContain('| worker opfs | 0 | 7 | 7 | 0 | 7 | 7 |');
  });
});
