import { describe, expect, it } from 'vitest';
import { attributeBytes, sourceGroup } from './no-coi-build-bundle.mjs';
import { accountBytes, distDifferences, renderReport } from './no-coi-build-report.mjs';

const file = (min: number, gzip: number, group: string) => ({
  body: Buffer.alloc(min),
  gzip: Buffer.alloc(gzip),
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

  it('counts a file once, for the artifact that fetched it, and the child’s cache hits apart', () => {
    const files = new Map([
      ['/page/page.js', file(100, 10, 'sdk')],
      ['/worker/worker.js', file(1000, 100, 'kernel')],
      ['/worker/late.js', file(50, 5, 'npm-client')],
    ]);
    const rifty = (path: string) => ({ kind: 'rifty', path, bytes: 0 });
    const beforeReady = [rifty('/page/page.js'), rifty('/worker/worker.js')];
    const counted = accountBytes(
      {
        beforeReady,
        untilBuilt: [
          ...beforeReady,
          { kind: 'npm', path: 'vite/-/vite-7.3.6.tgz', bytes: 7 },
          rifty('/worker/late.js'),
        ],
        loaded: {
          page: new Set(['/page/page.js']),
          worker: new Set(['/worker/worker.js', '/worker/late.js']),
          child: new Set(['/worker/worker.js', '/__rifty_sync_fs/1']),
          sw: new Set(),
        },
      },
      files,
    );
    expect(counted.bytes.beforeReady.total).toMatchObject({ min: 1100, gzip: 110 });
    expect(counted.bytes.untilBuilt.worker).toMatchObject({ min: 1050, gzip: 105 });
    expect(counted.bytes.untilBuilt.child).toMatchObject({ min: 0, gzip: 0 });
    expect(counted.childLoads).toMatchObject({ min: 1000, gzip: 100 });
    expect(counted.groups.untilBuilt).toEqual({
      'page sdk': 100,
      'worker kernel': 1000,
      'worker npm-client': 50,
    });
    expect(counted.npm).toEqual({ requests: 1, bytes: 7 });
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

  it('compares two results, and refuses two scenarios', () => {
    const result = (worker: number, buildMs: number) => {
      const sized = (min: number) => ({ min, gzip: min / 10, files: [] });
      const phase = {
        total: sized(worker),
        page: sized(0),
        worker: sized(worker),
        child: sized(0),
        sw: sized(0),
      };
      const heap = {
        page: { jsHeap: 1, buffers: 1 },
        worker: { jsHeap: 1, buffers: 1 },
      };
      return {
        gitSha: '0123456789abcdef',
        dirty: false,
        scenarioSha256: 'scenario',
        networks: {},
        environment: {},
        storages: {
          memory: {
            bytes: { beforeReady: phase, untilBuilt: phase },
            childLoads: sized(0),
            groups: {
              beforeReady: { 'worker vm': worker, 'worker fs': 5 },
              untilBuilt: { 'worker vm': worker, 'worker fs': 5 },
            },
            npm: { requests: 0, bytes: 0 },
            dist: [],
            samples: {
              localhost: [
                {
                  time: { bootMs: 1, installMs: 1, buildMs },
                  memory: { afterBoot: heap, afterBuild: heap },
                },
              ],
            },
          },
        },
      };
    };
    const report = renderReport(result(200_000, 100), result(150_000, 110));
    expect(report).toContain(
      '| memory · beforeReady · worker · min KB | 200.0 | 150.0 | -50.0 | -25.0 |',
    );
    expect(report).toContain(
      '| memory · localhost · buildMs | 100 (100–100) | 110 (110–110) | +10 | +10.0 |',
    );
    expect(report).toContain('| worker vm | 200000 | 150000 | -50000 | 200000 | 150000 | -50000 |');
    expect(report).not.toContain('worker fs');
    expect(() =>
      renderReport(result(1, 1), { ...result(1, 1), scenarioSha256: 'another' }),
    ).toThrow('not comparable: scenarioSha256 differs');
  });
});
