import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error plain .mjs module without type declarations
import {
  BROWSER_TEST_ID_LANES,
  NODE_TEST_ID_LANES,
  TEST_ID_LANES,
  checkTestIds,
  durationNotes,
  evaluateGate,
  expectation,
  loopGapNotes,
} from './ci-gate.mjs';

type Report = {
  lane: string;
  shard: number;
  total: number;
  listed: string[];
  executed: string[];
  durations?: Record<string, number>;
};

/** Every lane in two shards over [a, b, c]: a+b in shard 1, c in shard 2. */
function complete(): Report[] {
  return (TEST_ID_LANES as string[]).flatMap((lane) => {
    const listed = [`${lane} a`, `${lane} b`, `${lane} c`];
    return [
      { lane, shard: 1, total: 2, listed, executed: listed.slice(0, 2) },
      { lane, shard: 2, total: 2, listed, executed: listed.slice(2) },
    ];
  });
}

/** Defaults: the merge queue's candidate run with every lane green (the merge verdict). */
function gate(overrides: Record<string, unknown>): string[] {
  // the static pair by event: a candidate runs `static-queue`, any other run `lint-and-typecheck`
  const queue = (overrides.event ?? 'merge_group') === 'merge_group';
  return evaluateGate({
    event: 'merge_group',
    code: 'true',
    changeScope: 'success',
    lint: queue ? 'skipped' : 'success',
    staticQueue: queue ? 'success' : 'skipped',
    build: 'success',
    unit: 'success',
    packed: 'success',
    e2e: 'success',
    deploy: 'success',
    browserUnit: 'success',
    noCoi: 'success',
    browserFloor: 'success',
    proof: '',
    browserProof: '',
    testIds: complete(),
    ...overrides,
  });
}

describe('CI gate reducer', () => {
  it('passes a merge-queue candidate with every job green', () => {
    expect(gate({})).toEqual([]);
  });

  it('passes a docs-only PR with heavy jobs skipped', () => {
    expect(
      gate({
        code: 'false',
        unit: 'skipped',
        packed: 'skipped',
        e2e: 'skipped',
        deploy: 'skipped',
        browserUnit: 'skipped',
        noCoi: 'skipped',
        browserFloor: 'skipped',
      }),
    ).toEqual([]);
  });

  it('fails a docs-only PR whose heavy jobs unexpectedly ran', () => {
    expect(gate({ code: 'false' })).not.toEqual([]);
  });

  it('fails on any heavy job failure', () => {
    expect(gate({ e2e: 'failure' })).not.toEqual([]);
    expect(gate({ unit: 'cancelled' })).not.toEqual([]);
  });

  it('fails on lint failure regardless of classification', () => {
    expect(
      gate({
        event: 'push',
        code: 'false',
        lint: 'failure',
        unit: 'skipped',
        packed: 'skipped',
        e2e: 'skipped',
        deploy: 'skipped',
        browserUnit: 'skipped',
        noCoi: 'skipped',
        browserFloor: 'skipped',
      }),
    ).not.toEqual([]);
  });

  // false-fallback fault row: classifier death must degrade to the full suite,
  // never let heavy coverage silently skip (ADR-0323 §2/§4).
  it('names only the dead classifier when heavy jobs failed open and ran green', () => {
    const errors = gate({ code: '', changeScope: 'failure' });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('change-scope');
    expect(errors[0]).toContain('fails open');
    expect(errors[0]).not.toContain('invalid');
    // a red is read, never re-run (flake-incidents): the advice routes there
    expect(errors[0]).toContain('docs/process/rules/flake-incidents.md');
  });

  it('never advises a rerun when change-scope died', () => {
    for (const event of ['pull_request', 'merge_group', 'push', ''])
      for (const lint of ['success', 'failure'])
        for (const error of gate({ event, code: '', changeScope: 'failure', lint }))
          expect(error).not.toMatch(/re-?run/u);
  });

  it('rejects skipped heavy jobs when the classifier died', () => {
    const errors = gate({
      code: '',
      changeScope: 'failure',
      unit: 'skipped',
      packed: 'skipped',
      e2e: 'skipped',
      deploy: 'skipped',
      browserUnit: 'skipped',
      noCoi: 'skipped',
      browserFloor: 'skipped',
    });
    expect(errors.filter((e: string) => e.includes("expected 'success'"))).toHaveLength(7);
  });

  it('rejects garbage classifier output from a successful job', () => {
    const errors = gate({ code: 'maybe' });
    expect(errors.some((e: string) => e.includes("invalid code='maybe'"))).toBe(true);
  });

  const heavySkipped = {
    unit: 'skipped',
    packed: 'skipped',
    e2e: 'skipped',
    deploy: 'skipped',
    browserUnit: 'skipped',
    noCoi: 'skipped',
    browserFloor: 'skipped',
  };
  // the lanes a draft's run leaves to the ready mark
  const browserSkipped = {
    packed: 'skipped',
    e2e: 'skipped',
    deploy: 'skipped',
    browserUnit: 'skipped',
    noCoi: 'skipped',
    browserFloor: 'skipped',
  };
  // a PR run's node lanes report (`run`, isolate-host, host-load); browser lanes upload none
  const prIds = complete().filter((r) => (NODE_TEST_ID_LANES as string[]).includes(r.lane));
  const pr = { event: 'pull_request', action: 'synchronize', ...browserSkipped, testIds: prIds };
  // the ready mark's run: every lane, its verdict is the required `CI gate`
  const ready = { event: 'pull_request', action: 'ready_for_review' };

  // A draft's push runs static + build + node; its gate is `CI draft gate`, which admits nothing
  // (ADR-0588 correction 2026-12-28b).
  it("passes a draft's run: static + build + node green, browser lanes skipped", () => {
    for (const action of ['opened', 'synchronize', 'reopened'])
      expect(gate({ ...pr, action }), action).toEqual([]);
  });

  it('passes a ready PR only with every lane green: a browser one red, cancelled or never run is red', () => {
    expect(gate(ready)).toEqual([]);
    for (const lane of ['unit', 'packed', 'e2e', 'deploy', 'browserUnit', 'noCoi', 'browserFloor'])
      for (const result of ['failure', 'cancelled', 'skipped', ''])
        expect(gate({ ...ready, [lane]: result }).length, `${lane} ${result}`).toBeGreaterThan(0);
    for (const lane of TEST_ID_LANES as string[])
      expect(gate({ ...ready, testIds: complete().filter((r) => r.lane !== lane) }), lane).toEqual([
        `${lane}: no test-ids report — a shard never ran or did not upload`,
      ]);
    // a ready PR judged on a draft's lanes
    expect(
      gate({ ...pr, ...ready }).filter((e: string) => e.endsWith("expected 'success'")),
    ).toHaveLength(6);
  });

  it('passes a documentation-only or process-only ready PR without a heavy lane', () => {
    expect(gate({ ...ready, code: 'false', ...heavySkipped, testIds: [] })).toEqual([]);
    const process = { process: 'true', staticProcess: 'true', build: 'skipped' };
    expect(gate({ ...ready, code: 'false', ...process, ...heavySkipped, testIds: [] })).toEqual([]);
  });

  it('a ready PR rests on no proof: neither a queue run nor a browser run stands in', () => {
    for (const o of [{ proof: '123' }, { browserProof: '8' }])
      expect(gate({ ...ready, ...o, ...heavySkipped, testIds: [] }).length).toBeGreaterThan(6);
  });

  it('fails a PR run whose node lane was withheld or failed, or whose browser lanes ran', () => {
    expect(gate({ ...pr, unit: 'skipped' })).toEqual([
      "unit-and-conformance concluded 'skipped'; expected 'success'",
    ]);
    expect(gate({ ...pr, unit: 'failure' })).toEqual([
      "unit-and-conformance concluded 'failure'; expected 'success'",
    ]);
    for (const lane of ['packed', 'e2e', 'deploy', 'browserUnit', 'noCoi', 'browserFloor'])
      expect(gate({ ...pr, [lane]: 'success' })).toHaveLength(1);
  });

  it("fails a PR run whose node `run` shards lost a file; browser lanes' ids are not asked", () => {
    const lost = prIds.map((r, i) => (i === 0 ? { ...r, executed: [] } : r));
    const errors = gate({ ...pr, testIds: lost });
    expect(errors.some((e: string) => e.startsWith('node-run:'))).toBe(true);
    expect(
      errors.some((e: string) => /^(e2e|browser-unit|no-coi|browser-floor|landing)/u.test(e)),
    ).toBe(false);
  });

  it('fails a PR run whose host-load step did not report (skipped, crashed or ran zero files)', () => {
    const errors = gate({ ...pr, testIds: prIds.filter((r) => r.lane !== 'node-host-load') });
    expect(errors).toEqual([
      'node-host-load: no test-ids report — a shard never ran or did not upload',
    ]);
  });

  it('fails a PR run whose isolate-host shard is missing, empty or lost a file', () => {
    const iso = (r: Report) => r.lane === 'isolate-host';
    const cases: [string, Report[]][] = [
      ['missing', prIds.filter((r) => !(iso(r) && r.shard === 2))],
      ['empty', prIds.map((r) => (iso(r) && r.shard === 1 ? { ...r, executed: [] } : r))],
      [
        'lost a file',
        prIds.map((r) => (iso(r) && r.shard === 1 ? { ...r, executed: r.executed.slice(1) } : r)),
      ],
      ['none', prIds.filter((r) => !iso(r))],
    ];
    for (const [name, testIds] of cases)
      expect(
        gate({ ...pr, testIds }).some((e: string) => e.startsWith('isolate-host:')),
        name,
      ).toBe(true);
  });

  it('passes a docs-only PR or candidate with every heavy lane skipped', () => {
    for (const event of ['pull_request', 'merge_group', 'push'])
      expect(gate({ event, code: 'false', ...heavySkipped, testIds: [] })).toEqual([]);
  });

  it('fails open on a PR when change-scope died: node runs, browser lanes stay off', () => {
    expect(gate({ ...pr, code: '', changeScope: 'failure' })).toHaveLength(1);
    expect(
      gate({ ...pr, code: '', changeScope: 'failure', unit: 'skipped' }).some((e: string) =>
        e.startsWith('unit-and-conformance'),
      ),
    ).toBe(true);
  });

  // A browser probe (`gh workflow run ci.yml --ref <branch>`, ADR-0588 correction 2026-12-19):
  // build + the browser lanes on a head; static and node are that head's PR run's.
  const probeIds = complete().filter((r) => (BROWSER_TEST_ID_LANES as string[]).includes(r.lane));
  const probe = {
    event: 'workflow_dispatch',
    lint: 'skipped',
    staticQueue: 'skipped',
    unit: 'skipped',
    testIds: probeIds,
  };

  it('passes a probe: build + browser lanes green, static and node skipped', () => {
    expect(gate(probe)).toEqual([]);
    expect(BROWSER_TEST_ID_LANES).toEqual(
      (TEST_ID_LANES as string[]).filter((l) => !(NODE_TEST_ID_LANES as string[]).includes(l)),
    );
    expect((BROWSER_TEST_ID_LANES as string[]).length).toBe(8);
  });

  it('fails a probe with a browser lane skipped, failed, cancelled or missing ids, or a static or node job that ran', () => {
    for (const lane of ['packed', 'e2e', 'deploy', 'browserUnit', 'noCoi', 'browserFloor'])
      for (const result of ['skipped', 'failure', 'cancelled', ''])
        expect(gate({ ...probe, [lane]: result }).length, `${lane} ${result}`).toBeGreaterThan(0);
    for (const lane of BROWSER_TEST_ID_LANES as string[])
      expect(gate({ ...probe, testIds: probeIds.filter((r) => r.lane !== lane) }), lane).toEqual([
        `${lane}: no test-ids report — a shard never ran or did not upload`,
      ]);
    expect(gate({ ...probe, unit: 'success' })).toEqual([
      "unit-and-conformance concluded 'success'; expected 'skipped'",
    ]);
    expect(gate({ ...probe, lint: 'success' })).toEqual([
      "lint-and-typecheck concluded 'success'; expected 'skipped'",
    ]);
    expect(gate({ ...probe, staticQueue: 'success' })).toEqual([
      "static-queue concluded 'success'; expected 'skipped'",
    ]);
    expect(gate({ ...probe, build: 'failure' }).length).toBeGreaterThan(0);
    // change-scope reads a dispatch as code: a probe classified docs-only ran no browser lane
    expect(
      gate({
        ...probe,
        code: 'false',
        packed: 'skipped',
        e2e: 'skipped',
        deploy: 'skipped',
        browserUnit: 'skipped',
        noCoi: 'skipped',
        browserFloor: 'skipped',
        testIds: [],
      }),
    ).toEqual(["change-scope emitted code='false' on a probe: it has no diff to read"]);
    // a queue proof is a push's: a probe resting on one is red
    expect(
      gate({ ...probe, proof: '123' }).some((e: string) => e.startsWith("queue proof '123'")),
    ).toBe(true);
  });

  // Every lane the candidate skipped, failed or lost is red: the queue never merges it.
  it('fails a candidate (merge_group) with any lane skipped, failed, cancelled or missing ids', () => {
    for (const lane of ['unit', 'packed', 'e2e', 'deploy', 'browserUnit', 'noCoi', 'browserFloor'])
      for (const result of ['skipped', 'failure', 'cancelled', ''])
        expect(gate({ [lane]: result }).length, `${lane} ${result}`).toBeGreaterThan(0);
    for (const lane of TEST_ID_LANES as string[])
      expect(
        gate({ testIds: complete().filter((r) => r.lane !== lane) }).some((e: string) =>
          e.startsWith(`${lane}: no test-ids report`),
        ),
        lane,
      ).toBe(true);
    // a candidate run as a PR run (browser lanes off): every browser lane and its ids are red
    const asPr = gate({ ...browserSkipped, testIds: prIds });
    expect(asPr.filter((e: string) => e.endsWith("expected 'success'"))).toHaveLength(6);
    expect(asPr.filter((e: string) => e.includes(': no test-ids report'))).toHaveLength(8);
  });

  // A push to main: proven by a green merge_group run at its SHA → node + browser skipped;
  // otherwise (no proof, queue off, proof unreadable) the full gate.
  const proven = { event: 'push', proof: '123', browserProof: '123' };
  it('passes a proven push with node and browser lanes skipped', () => {
    expect(gate({ ...proven, ...heavySkipped, testIds: [] })).toEqual([]);
  });

  it('fails a proven push whose static stage or build is red', () => {
    expect(gate({ ...proven, lint: 'failure', ...heavySkipped, testIds: [] })).toEqual([
      "lint-and-typecheck concluded 'failure'; expected 'success'",
    ]);
    expect(gate({ ...proven, build: 'failure', ...heavySkipped, testIds: [] })).toEqual([
      "build concluded 'failure'; expected 'success'",
    ]);
  });

  it('fails an unproven push with any lane skipped: no proof means the full gate', () => {
    expect(gate({ event: 'push' })).toEqual([]);
    for (const lane of ['unit', 'packed', 'e2e', 'deploy', 'browserUnit', 'noCoi', 'browserFloor'])
      expect(gate({ event: 'push', [lane]: 'skipped' }).length, lane).toBeGreaterThan(0);
    expect(
      gate({ event: 'push', ...heavySkipped, testIds: [] }).filter((e: string) =>
        e.endsWith("expected 'success'"),
      ),
    ).toHaveLength(7);
  });

  it('honours a proof only on a classified push to main', () => {
    for (const event of ['pull_request', 'merge_group', ''])
      expect(
        gate({ event, proof: '123', ...heavySkipped, testIds: [] }).some((e: string) =>
          e.startsWith("queue proof '123'"),
        ),
        event,
      ).toBe(true);
    // a proof that names no run id (a classifier printing `null`) is no proof
    for (const proof of ['null', 'undefined', '12a', ' 7'])
      expect(
        gate({ event: 'push', proof, ...heavySkipped, testIds: [] }).some((e: string) =>
          e.startsWith(`queue proof '${proof}'`),
        ),
        proof,
      ).toBe(true);
    // a dead classifier emits none; a proof beside it is no proof: the full gate binds
    expect(
      gate({ event: 'push', proof: '123', code: '', changeScope: 'failure' }).some((e: string) =>
        e.startsWith("queue proof '123'"),
      ),
    ).toBe(true);
    expect(
      gate({ event: 'push', proof: '123', code: 'false', ...heavySkipped, testIds: [] }).some(
        (e: string) => e.startsWith("queue proof '123'"),
      ),
    ).toBe(true);
  });

  // A candidate whose PR head has a green probe (ADR-0588 correction 2026-12-28): the browser lanes
  // skip, everything else binds; main's push, its node and packed lanes proven, runs them.
  const probed = { browserProof: '8', ...browserSkipped, packed: 'success', testIds: prIds };
  const owed = {
    event: 'push',
    proof: '123',
    unit: 'skipped',
    packed: 'skipped',
    testIds: complete().filter((r) => (BROWSER_TEST_ID_LANES as string[]).includes(r.lane)),
  };

  it('passes a candidate resting on a probe: static, build, node and packed green, browser lanes skipped', () => {
    expect(gate(probed)).toEqual([]);
  });

  it('fails a candidate resting on a probe with any lane the probe does not stand for not green', () => {
    for (const [job, name] of [
      ['staticQueue', 'static-queue'],
      ['build', 'build'],
      ['unit', 'unit-and-conformance'],
      ['packed', 'packed-consumer'],
    ] as const)
      for (const result of ['failure', 'cancelled', 'skipped', ''])
        expect(gate({ ...probed, [job]: result }), `${name} ${result}`).toContain(
          `${name} concluded '${result}'; expected 'success'`,
        );
    for (const lane of NODE_TEST_ID_LANES as string[])
      expect(gate({ ...probed, testIds: prIds.filter((r) => r.lane !== lane) }), lane).toEqual([
        `${lane}: no test-ids report — a shard never ran or did not upload`,
      ]);
    // a browser lane that ran beside the probe's stand-in, or was skipped without one
    for (const lane of ['e2e', 'deploy', 'browserUnit', 'noCoi', 'browserFloor'])
      expect(gate({ ...probed, [lane]: 'success' }), lane).toHaveLength(1);
    expect(
      gate({ ...probed, browserProof: '' }).filter((e: string) => e.endsWith("expected 'success'")),
    ).toHaveLength(5);
  });

  it('passes a push whose candidate rested on a probe only with every browser lane green', () => {
    expect(gate(owed)).toEqual([]);
    for (const lane of ['e2e', 'deploy', 'browserUnit', 'noCoi', 'browserFloor'])
      for (const result of ['failure', 'cancelled', 'skipped', ''])
        expect(gate({ ...owed, [lane]: result }).length, `${lane} ${result}`).toBeGreaterThan(0);
    for (const lane of BROWSER_TEST_ID_LANES as string[])
      expect(gate({ ...owed, testIds: owed.testIds.filter((r) => r.lane !== lane) }), lane).toEqual(
        [`${lane}: no test-ids report — a shard never ran or did not upload`],
      );
    // the proven lanes do not run twice
    for (const lane of ['unit', 'packed'])
      expect(gate({ ...owed, [lane]: 'success' }), lane).toHaveLength(1);
    expect(gate({ ...owed, lint: 'failure', ...heavySkipped, testIds: [] })).toEqual([
      "lint-and-typecheck concluded 'failure'; expected 'success'",
      'heavy lanes withheld behind non-green static stage — fix lint-and-typecheck and push',
    ]);
  });

  it('honours a browser proof only on a classified candidate, or a push the queue proved', () => {
    const refused = (o: Record<string, unknown>) =>
      gate({ ...heavySkipped, testIds: [], browserProof: '8', ...o }).some((e: string) =>
        e.startsWith("browser proof '"),
      );
    for (const event of ['pull_request', 'workflow_dispatch', 'push', ''])
      expect(refused({ event }), event).toBe(true);
    for (const event of ['pull_request', 'workflow_dispatch', 'merge_group', ''])
      expect(refused({ event, proof: '123' }), `${event} beside a queue proof`).toBe(true);
    for (const browserProof of ['null', 'undefined', '12a', ' 7'])
      expect(refused({ browserProof }), browserProof).toBe(true);
    expect(refused({ code: 'false' })).toBe(true);
    expect(refused({ code: '', changeScope: 'failure' })).toBe(true);
    // refused: the browser lanes still bind
    expect(
      gate({ ...probed, code: '', changeScope: 'failure' }).filter((e: string) =>
        e.endsWith("expected 'success'"),
      ),
    ).toHaveLength(5);
  });

  // The wiring: ci.yml's env of the gate step, the script's reading of it, its exit code.
  it("reads every job's own result: the script run as ci.yml runs it names the one that is red", async () => {
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
    const step = workflow.slice(workflow.indexOf('      - name: Require every applicable job\n'));
    const wired = [
      ...step.matchAll(/^ {10}([A-Z0-9_]+): \$\{\{ needs\.([a-z0-9-]+)\.result \}\}$/gmu),
    ].map((m) => [m[1] ?? '', m[2] ?? ''] as const);
    const root = mkdtempSync(join(tmpdir(), 'rifty-ci-gate-'));
    try {
      const reports = complete().filter((r) => (NODE_TEST_ID_LANES as string[]).includes(r.lane));
      for (const [i, r] of reports.entries())
        writeFileSync(join(root, `${i}.json`), JSON.stringify(r));
      // a candidate resting on a probe
      const skipped = [
        'lint-and-typecheck',
        'e2e-chromium',
        'e2e-deploy',
        'browser-unit-chromium',
        'no-coi-chromium',
        'browser-floor-chromium',
      ];
      const run = async (red?: string, over: Record<string, string> = {}) => {
        const results = Object.fromEntries(
          wired.map(([env, job]) => [
            env,
            job === red ? 'failure' : skipped.includes(job) ? 'skipped' : 'success',
          ]),
        );
        const env = {
          PATH: process.env.PATH ?? '',
          EVENT: 'merge_group',
          CODE: 'true',
          PROOF: '',
          BROWSER_PROOF: '8',
          TEST_IDS_DIR: root,
          ...results,
          ...over,
        };
        return new Promise<{ code: unknown; errors: string[] }>((ok) =>
          execFile(
            'node',
            ['tools/checks/ci-gate.mjs'],
            { env, encoding: 'utf8' },
            (error, stdout) =>
              ok({
                code: error ? error.code : 0,
                errors: stdout.split('\n').filter((l) => l.startsWith('::error::')),
              }),
          ),
        );
      };
      expect(await run()).toEqual({ code: 0, errors: [] });
      // the same lanes as a PR's run: a draft's gate is green, a ready PR's names what never ran
      const asPr = { EVENT: 'pull_request', BROWSER_PROOF: '', PACKED_RESULT: 'skipped' };
      const statics = { LINT_RESULT: 'success', STATIC_QUEUE_RESULT: 'skipped' };
      const draft = await run('', { ...asPr, ...statics, ACTION: 'synchronize' });
      expect(draft).toEqual({ code: 0, errors: [] });
      const ready = await run('', { ...asPr, ...statics, ACTION: 'ready_for_review' });
      expect(ready.code).toBe(1);
      expect(ready.errors.filter((e) => e.endsWith("expected 'success'"))).toHaveLength(6);
      expect(wired.map(([, job]) => job)).toHaveLength(11);
      const runs = await Promise.all(wired.map(async ([, job]) => [job, await run(job)] as const));
      for (const [job, { code, errors }] of runs) {
        expect(code, job).toBe(1);
        const own = [expect.stringContaining(`::error::${job} concluded 'failure'`)];
        // a dead change-scope admits no skipped lane either: its own line stands among theirs
        expect(errors, job).toEqual(job === 'change-scope' ? expect.arrayContaining(own) : own);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("names the run a candidate's browser lanes rest on, and what a push still owes", () => {
    expect(expectation('merge_group', '', 'true', '', '8')).toContain('run 8 passed them');
    expect(expectation('merge_group', '', 'true', '', '')).toContain('every lane');
    expect(expectation('merge_group', '', 'true', '', '')).toContain('no green browser run');
    const line = expectation('push', '123', 'true', '', '');
    expect(line).toContain('merge_group run 123');
    expect(line).toContain('browser lanes run here');
    expect(expectation('push', '123', 'true', '', '21')).toContain(
      'browser lanes passed in run 21',
    );
  });

  it('says on every event which lanes it expects', () => {
    expect(expectation('pull_request', '')).toContain('the ready mark runs every lane');
    expect(expectation('pull_request', '', '', '', '', 'ready_for_review')).toContain('every lane');
    expect(expectation('pull_request', '', '', '', '', 'ready_for_review')).toContain(
      'admits the PR to the merge queue',
    );
    expect(expectation('workflow_dispatch', '')).toContain('browser probe');
    expect(expectation('workflow_dispatch', '')).toContain(
      'neither admits to the queue nor blocks',
    );
    expect(expectation('workflow_dispatch', '')).not.toContain('every lane');
    expect(expectation('merge_group', '')).toContain('every lane');
    expect(expectation('push', '')).toContain('every lane');
    expect(expectation('push', '123')).toContain('merge_group run 123');
    expect(expectation('', '')).toContain('every lane');
    // a docs-only scope expects the heavy lanes skipped: the line says so (#595's candidate
    // 47694395572 printed "every lane" while its gate rightly expected them skipped)
    for (const event of ['pull_request', 'merge_group', 'push'])
      expect(expectation(event, '', 'false')).toContain('documentation-only');
    expect(expectation('merge_group', '', 'true')).toContain('every lane');
    expect(expectation('push', '123', 'true')).toContain('merge_group run 123');
  });

  // Static stage gates the heavy lanes (ADR-0323 correction 2026-12-06): a
  // red or timed-out lint-and-typecheck leaves them skipped; the gate reads red.
  it('fails a run whose heavy lanes were withheld behind red static', () => {
    const errors = gate({ event: 'push', lint: 'failure', ...heavySkipped });
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('lint-and-typecheck');
    expect(errors[1]).toContain('static');
  });

  it('fails a run whose static stage timed out and withheld the heavy lanes', () => {
    expect(gate({ event: 'push', lint: 'cancelled', ...heavySkipped }).length).toBeGreaterThan(0);
  });

  it('flags heavy lanes that ran despite red static', () => {
    const errors = gate({ event: 'push', lint: 'failure' });
    expect(errors.filter((e: string) => e.includes("expected 'skipped'"))).toHaveLength(7);
  });

  it('names the static stage, not a rerun, when the classifier died behind red static', () => {
    const errors = gate({
      event: 'push',
      code: '',
      changeScope: 'failure',
      lint: 'failure',
      ...heavySkipped,
    });
    const classifier = errors.find((e: string) => e.startsWith('change-scope'));
    expect(classifier).toContain('static');
    expect(classifier).not.toContain('rerun');
  });

  // ADR-0323 correction 2026-12-07: a candidate's lanes do not wait for the static stage; it runs
  // beside them as `static-queue`. Each event requires its own job of the pair; the other skipped.
  it('fails a candidate whose static-queue is not green, its lanes ran: the static job named', () => {
    for (const staticQueue of ['failure', 'cancelled', 'skipped', ''])
      expect(gate({ staticQueue }), staticQueue).toEqual([
        `static-queue concluded '${staticQueue}'; expected 'success'`,
      ]);
  });

  it('fails a candidate that ran the PR static job, and a PR or push that ran static-queue', () => {
    expect(gate({ lint: 'success' })).toEqual([
      "lint-and-typecheck concluded 'success'; expected 'skipped'",
    ]);
    // every result but `skipped`: the exhaustive rows hold static-queue at its 3 classes
    for (const event of ['pull_request', 'push', ''])
      for (const staticQueue of ['success', 'failure', 'cancelled', '']) {
        const errors = gate({ event, staticQueue });
        expect(errors, `${event} ${staticQueue}`).toContain(
          `static-queue concluded '${staticQueue}'; expected 'skipped'`,
        );
      }
  });

  it('fails a PR whose static stage was skipped: its lanes are withheld, never a go', () => {
    const errors = gate({ event: 'pull_request', lint: 'skipped', unit: 'skipped' });
    expect(errors[0]).toBe("lint-and-typecheck concluded 'skipped'; expected 'success'");
    expect(errors).toContain(
      'heavy lanes withheld behind non-green static stage — fix lint-and-typecheck and push',
    );
  });

  // Exhaustive: the gate is green only for the verdicts each event may rest on (ADR-0588).
  // The reducer reads a job result by equality with 'success'/'skipped': 'failure' and '' are
  // 'cancelled''s class (3^7 lane rows, not 5^7); the sweep after these rows turns every scalar
  // of every green through all its raw values. One row per event × lint class × proof pair: the
  // sync loop yields a macrotask per 2187 lane rows (a sync loop never lets the row's timer fire).
  const results = ['success', 'failure', 'cancelled', 'skipped', ''];
  const classes = ['success', 'cancelled', 'skipped'];
  const lanes = ['unit', 'packed', 'e2e', 'deploy', 'browserUnit', 'noCoi', 'browserFloor'];
  const laneRows = lanes.reduce<Record<string, string>[]>(
    (rows, lane) => rows.flatMap((row) => classes.map((c) => ({ ...row, [lane]: c }))),
    [{}],
  );
  const oneShard: Report[] = (TEST_ID_LANES as string[]).map((lane) => ({
    lane,
    shard: 1,
    total: 1,
    listed: [lane],
    executed: [lane],
  }));
  type Row = Record<string, string>;
  /** The rule, written apart from the reducer: what each event may rest on. */
  function allowed(r: Row): boolean {
    const is = (names: string[], c: string) => names.every((n) => r[n] === c);
    const node = ['unit', 'packed'];
    const browser = ['e2e', 'deploy', 'browserUnit', 'noCoi', 'browserFloor'];
    const statics =
      r.event === 'merge_group'
        ? r.lint === 'skipped' && r.staticQueue === 'success'
        : r.event === 'workflow_dispatch'
          ? r.lint === 'skipped' && r.staticQueue === 'skipped'
          : r.lint === 'success' && r.staticQueue === 'skipped';
    if (!statics || r.changeScope !== 'success' || r.build !== 'success') return false;
    if (r.code === 'false')
      return r.event !== 'workflow_dispatch' && !r.proof && !r.browserProof && is(lanes, 'skipped');
    if (r.code !== 'true') return false;
    if (r.event === 'push' && r.proof)
      return is(node, 'skipped') && is(browser, r.browserProof ? 'skipped' : 'success');
    if (r.proof) return false;
    if (r.event === 'merge_group')
      return is(node, 'success') && is(browser, r.browserProof ? 'skipped' : 'success');
    if (r.browserProof) return false;
    if (r.event === 'pull_request' && r.action !== 'ready_for_review')
      return r.unit === 'success' && is(['packed', ...browser], 'skipped');
    if (r.event === 'workflow_dispatch')
      return r.unit === 'skipped' && is(['packed', ...browser], 'success');
    return is(lanes, 'success');
  }
  const verdict = (r: Row) => {
    const green = evaluateGate({ ...r, testIds: oneShard }).length === 0;
    if (green !== allowed(r))
      throw new Error(`gate ${green ? 'green' : 'red'}: ${JSON.stringify(r)}`);
    return green;
  };
  // Greens per proof pair (queue proof, browser proof), with the event's static pair
  const greensOn: Record<string, Record<string, number>> = {
    // the event's lanes, or a docs-only scope
    pull_request: { '|': 2 },
    'pull_request ready_for_review': { '|': 2 },
    merge_group: { '|': 2, '|8': 1 },
    push: { '|': 2, '7|': 1, '7|8': 1 },
    workflow_dispatch: { '|': 1 },
    '': { '|': 2 },
  };
  for (const [key, event, action] of Object.keys(greensOn).map((k) => [k, ...k.split(' ')]))
    for (const lint of classes)
      for (const [proof, browserProof] of [
        ['', ''],
        ['7', ''],
        ['', '8'],
        ['7', '8'],
      ] as const)
        it(`is green only for what its event may rest on: '${key}', lint '${lint}', proofs '${proof}' '${browserProof}'`, async () => {
          const staticSkipped = event === 'merge_group' || event === 'workflow_dispatch';
          const want =
            lint === (staticSkipped ? 'skipped' : 'success')
              ? (greensOn[key]?.[`${proof}|${browserProof}`] ?? 0)
              : 0;
          let greens = 0;
          for (const code of ['true', 'false', '', 'maybe'])
            for (const changeScope of ['success', 'cancelled'])
              for (const staticQueue of classes)
                for (const build of classes) {
                  await new Promise<void>((resolve) => setImmediate(resolve));
                  const scope = { event, action, proof, browserProof, code, changeScope };
                  for (const row of laneRows)
                    if (verdict({ ...scope, lint, staticQueue, build, ...row })) greens++;
                }
          expect(greens).toBe(want);
        }, 20_000);

  it('turns red on any raw result of any one job off a green row', () => {
    let greens = 0;
    for (const [event = '', action = ''] of Object.keys(greensOn).map((k) => k.split(' ')))
      for (const pair of ['|', '7|', '|8', '7|8'])
        for (const code of ['true', 'false'])
          for (const row of laneRows) {
            const [proof = '', browserProof = ''] = pair.split('|');
            const queue = event === 'merge_group';
            const base: Row = {
              ...{
                event,
                action,
                proof,
                browserProof,
                code,
                changeScope: 'success',
                build: 'success',
              },
              lint: queue || event === 'workflow_dispatch' ? 'skipped' : 'success',
              staticQueue: queue ? 'success' : 'skipped',
              ...row,
            };
            if (!allowed(base)) continue;
            greens++;
            for (const job of ['changeScope', 'build', 'lint', 'staticQueue', ...lanes])
              for (const result of results)
                expect(verdict({ ...base, [job]: result }), `${job} ${result}`).toBe(
                  result === base[job],
                );
          }
    expect(greens).toBe(14);
  });

  // Build job (ADR-0323 correction 2026-12-06b): heavy lanes do not wait on it; the deploy
  // lane consumes its playground-dist and does. Red, cancelled or absent build → red gate.
  it('fails a run whose build is red: deploy withheld, the other lanes ran', () => {
    const deployLanes = ['e2e-prod', 'e2e-hosted', 'landing'];
    const testIds = complete().filter((r) => !deployLanes.includes(r.lane));
    for (const build of ['failure', 'cancelled', 'skipped', '']) {
      const errors = gate({ build, deploy: 'skipped', testIds });
      expect(errors[0]).toContain(`build concluded '${build}'`);
      expect(errors[1]).toContain('e2e-deploy withheld behind non-green build');
      expect(errors.slice(2)).toEqual(
        deployLanes.map((l) => expect.stringContaining(`${l}: no test-ids`)),
      );
    }
  });

  it('flags a deploy lane that ran without a green build', () => {
    const errors = gate({ build: 'failure' });
    expect(errors.some((e: string) => e.includes("e2e-deploy concluded 'success'"))).toBe(true);
  });

  it('fails a green build whose deploy lane failed or was cancelled (missing artifact)', () => {
    expect(gate({ deploy: 'failure' })).toEqual([
      "e2e-deploy concluded 'failure'; expected 'success'",
    ]);
    expect(gate({ deploy: 'cancelled' }).length).toBeGreaterThan(0);
  });

  it('fails a docs-only run or a PR run whose build is red', () => {
    expect(gate({ code: 'false', build: 'failure', ...heavySkipped })).toHaveLength(1);
    expect(gate({ ...pr, build: 'failure' })).toHaveLength(1);
  });

  // Process-only diff (ci-change-scope.mjs `processOnly`): the static job runs `pr:check
  // --process` by its own classification, build skips; both classes must agree.
  const processRun = { code: 'false', process: 'true', staticProcess: 'true', build: 'skipped' };
  it('passes a process-only PR or candidate: static job green, build and every lane skipped', () => {
    for (const event of ['pull_request', 'merge_group'])
      expect(gate({ event, ...processRun, ...heavySkipped, testIds: [] }), event).toEqual([]);
  });

  it('fails a process-only run whose build ran, failed or whose static job is not green', () => {
    for (const build of ['success', 'failure', 'cancelled'])
      expect(gate({ ...pr, ...processRun, ...heavySkipped, build, testIds: [] })).toEqual([
        `build concluded '${build}'; expected 'skipped'`,
      ]);
    expect(gate({ ...pr, ...processRun, ...heavySkipped, lint: 'failure', testIds: [] })).toContain(
      "lint-and-typecheck concluded 'failure'; expected 'success'",
    );
    expect(gate({ ...processRun, ...heavySkipped, staticQueue: 'failure', testIds: [] })).toContain(
      "static-queue concluded 'failure'; expected 'success'",
    );
  });

  it('fails a run whose build skipped without a process-only scope (docs, code, dead scope)', () => {
    expect(gate({ code: 'false', build: 'skipped', ...heavySkipped, testIds: [] })).toEqual([
      "build concluded 'skipped'; expected 'success'",
    ]);
    expect(gate({ ...pr, build: 'skipped' })).toContain(
      "build concluded 'skipped'; expected 'success'",
    );
    // change-scope died: no class, build runs (its `if` fails open)
    expect(
      gate({ ...pr, code: '', changeScope: 'failure', process: '', build: 'skipped' }),
    ).toContain("build concluded 'skipped'; expected 'success'");
  });

  it('fails when the static job ran for another scope than change-scope classified', () => {
    // the static job ran the process lanes, change-scope says docs or code or died
    expect(gate({ ...pr, staticProcess: 'true' })).toContain(
      "static job classified process='true', change-scope process='' (success): the static stage ran for another scope",
    );
    expect(
      gate({
        code: 'false',
        staticProcess: 'true',
        process: 'false',
        ...heavySkipped,
        testIds: [],
      }),
    ).toHaveLength(1);
    expect(
      gate({ ...pr, code: '', changeScope: 'failure', process: 'true', staticProcess: 'true' }),
    ).toContain(
      "static job classified process='true', change-scope process='true' (failure): the static stage ran for another scope",
    );
    // change-scope says process, the static job ran the full stage (its classifier failed open)
    expect(
      gate({ ...pr, ...processRun, staticProcess: '', ...heavySkipped, testIds: [] }),
    ).toHaveLength(1);
    // a process class on a code diff is a broken classifier
    expect(
      gate({ ...pr, code: 'true', process: 'true', staticProcess: 'true', build: 'skipped' }),
    ).toContain(
      "change-scope emitted process='true' with code='true': process-only is documentation-only",
    );
  });

  it('says a process-only scope runs the process lanes only', () => {
    for (const event of ['pull_request', 'merge_group'])
      expect(expectation(event, '', 'false', 'true')).toContain('process-only');
    expect(expectation('pull_request', '', 'false', 'false')).toContain('documentation-only');
    expect(expectation('pull_request', '', 'true', 'true')).not.toContain('process-only');
  });

  // Completeness (tools/ci/run-shard.mjs reports): a lost or doubled test reds the gate.
  it('fails a green run whose shards dropped a listed test', () => {
    const reports = complete();
    reports[1] = { ...reports[1], executed: [] };
    const errors = gate({ testIds: reports });
    expect(errors.some((e) => e.includes('executed zero tests'))).toBe(true);
    expect(errors.some((e) => e.includes('1 listed tests executed in no shard'))).toBe(true);
  });

  it('fails when one test ran in two shards', () => {
    const reports = complete();
    reports[1] = { ...reports[1], executed: [...reports[1].executed, reports[0].executed[0]] };
    expect(gate({ testIds: reports }).some((e) => e.includes('more than one shard'))).toBe(true);
  });

  it('fails when a shard never uploaded (cancelled, never started)', () => {
    const errors = gate({ testIds: complete().slice(1) });
    expect(errors.some((e) => e.includes('shard 1/2 has 0 reports'))).toBe(true);
    const lane = TEST_ID_LANES[1];
    const noLane = complete().filter((r) => r.lane !== lane);
    expect(gate({ testIds: noLane }).some((e) => e.includes(`${lane}: no test-ids report`))).toBe(
      true,
    );
  });

  it('fails when shards listed different tests or a test outside the list ran', () => {
    const reports = complete();
    reports[1] = { ...reports[1], listed: reports[1].listed.slice(1) };
    expect(gate({ testIds: reports }).some((e) => e.includes('listed different tests'))).toBe(true);
    const stray = complete();
    stray[0] = { ...stray[0], executed: [...stray[0].executed, 'renamed › old title'] };
    expect(gate({ testIds: stray }).some((e) => e.includes('not in --list'))).toBe(true);
  });

  it('fails on a lane without a gate entry, a lane listing nothing, and a stray shard', () => {
    const unknown = [
      ...complete(),
      { lane: 'new-lane', shard: 1, total: 1, listed: ['x'], executed: ['x'] },
    ];
    expect(
      gate({ testIds: unknown }).some((e) => e.includes("'new-lane' has no CI gate entry")),
    ).toBe(true);
    const empty = complete().map((r) => ({ ...r, listed: [], executed: [] }));
    expect(checkTestIds(empty).some((e: string) => e.includes('--list found zero tests'))).toBe(
      true,
    );
    const stray = [...complete(), { ...complete()[0], shard: 3 }];
    expect(checkTestIds(stray).some((e: string) => e.includes('stray shard 3/2'))).toBe(true);
  });

  it('checks completeness only when the heavy lanes had to run', () => {
    expect(gate({ code: 'false', ...heavySkipped, testIds: [] })).toEqual([]);
    expect(gate({ testIds: [] }).length).toBeGreaterThan(0);
    // classifier died: heavy lanes fail open and run — completeness still binds.
    expect(gate({ code: '', changeScope: 'failure', testIds: [] }).length).toBeGreaterThan(1);
  });
});

describe('recorded durations against the units a lane ran (notices, never red)', () => {
  /** One lane in two shards over units a, b (each with its measured seconds). */
  const lane = (seconds: Record<string, number>): Report[] => {
    const listed = ['a', 'b'];
    return [
      {
        lane: 'isolate-host',
        shard: 1,
        total: 2,
        listed,
        executed: ['a'],
        durations: { a: seconds.a ?? 0 },
      },
      {
        lane: 'isolate-host',
        shard: 2,
        total: 2,
        listed,
        executed: ['b'],
        durations: { b: seconds.b ?? 0 },
      },
    ];
  };
  const REFRESH =
    'refresh: node tools/ci/shard-plan.mjs record <run dir>... (a downloaded test-ids-* dir per run; median per unit)';

  it('notes nothing when the record matches what ran; a lane without a record is not judged', () => {
    expect(
      durationNotes(lane({ a: 1, b: 2 }), () => JSON.stringify({ 'isolate-host': { a: 1, b: 2 } })),
    ).toEqual([]);
    expect(durationNotes(lane({ a: 1, b: 2 }), () => JSON.stringify({}))).toEqual([]);
  });

  it('notes units without a record, records no shard ran, and units past about ×1.43 and 60 s', () => {
    expect(
      durationNotes(lane({ a: 1, b: 200 }), () =>
        JSON.stringify({ 'isolate-host': { b: 90, gone: 700 } }),
      ),
    ).toEqual([
      'isolate-host: 1 units without a recorded duration: a',
      'isolate-host: 1 recorded units no shard ran: gone',
      'isolate-host: 1 units past about ×1.43 their record: b 200 s (recorded 90)',
      REFRESH,
    ]);
    const growth = (b: number, recorded: number) =>
      durationNotes(lane({ a: 1, b }), () =>
        JSON.stringify({ 'isolate-host': { a: 1, b: recorded } }),
      );
    // ratio: 1428 s is under 1000 / 0.7 (1428.6), 1429 s past it
    expect(growth(1428, 1000)).toEqual([]);
    expect(growth(1429, 1000)).toEqual([
      'isolate-host: 1 units past about ×1.43 their record: b 1429 s (recorded 1000)',
      REFRESH,
    ]);
    // 60 s floor: 160 s is past 100 / 0.7 but exactly 60 s off, 161 s is 61 s off
    expect(growth(160, 100)).toEqual([]);
    expect(growth(161, 100)).toEqual([
      'isolate-host: 1 units past about ×1.43 their record: b 161 s (recorded 100)',
      REFRESH,
    ]);
  });

  it('notes units under about 0.7 of their record and 60 s below it', () => {
    const shrink = (b: number, recorded: number) =>
      durationNotes(lane({ a: 1, b }), () =>
        JSON.stringify({ 'isolate-host': { a: 1, b: recorded } }),
      );
    // the motivating case: streams-scenario recorded 428 s, ran 274 s (0.64)
    expect(shrink(274, 428)).toEqual([
      'isolate-host: 1 units under about 0.7 of their record: b 274 s (recorded 428)',
      REFRESH,
    ]);
    // ratio: exactly 0.7 is not under it
    expect(shrink(700, 1000)).toEqual([]);
    expect(shrink(699, 1000)).toEqual([
      'isolate-host: 1 units under about 0.7 of their record: b 699 s (recorded 1000)',
      REFRESH,
    ]);
    // 60 s floor: 90 s is under 0.7 × 150 but exactly 60 s off, 89 s is 61 s off
    expect(shrink(90, 150)).toEqual([]);
    expect(shrink(89, 150)).toEqual([
      'isolate-host: 1 units under about 0.7 of their record: b 89 s (recorded 150)',
      REFRESH,
    ]);
  });

  it('judges no record "not run" for a lane with a missing shard (checkTestIds reds that)', () => {
    const one = lane({ a: 1, b: 2 }).slice(0, 1);
    expect(durationNotes(one, () => JSON.stringify({ 'isolate-host': { a: 1, b: 2 } }))).toEqual(
      [],
    );
    expect(checkTestIds(one, ['isolate-host']).length).toBeGreaterThan(0);
  });

  it("a record it cannot read is one notice, not a throw (the gate stays the reducer's)", () => {
    const ran = lane({ a: 1, b: 2 });
    expect(durationNotes(ran, () => '{')).toEqual([
      expect.stringMatching(/^recorded durations not judged: /),
    ]);
    expect(durationNotes(ran, () => JSON.stringify({ 'isolate-host': true }))).toEqual([
      expect.stringMatching(/^recorded durations not judged: /),
    ]);
    const absent = () => {
      throw new Error('ENOENT: test-durations.json');
    };
    expect(durationNotes(ran, absent)).toEqual([
      'recorded durations not judged: ENOENT: test-durations.json',
    ]);
  });
});

describe('loopGapNotes (vitest-loop-gap.ts: a worker blocked near the 60 s RPC timer)', () => {
  const shard = (loopGaps: Record<string, number> | undefined, cpu?: string) => ({
    lane: 'node-run',
    shard: 1,
    total: 2,
    listed: [],
    executed: [],
    loopGaps,
    cpu,
  });

  it('names each file over 40 s with its seconds and the shard CPU; none at or under', () => {
    expect(
      loopGapNotes([
        shard(
          { '[unit] › a.test.ts': 40, '[unit] › b.test.ts': 41.25 },
          'AMD EPYC 7763 64-Core Processor',
        ),
        shard(undefined),
        shard({ '[unit] › c.test.ts': 66 }),
      ]),
    ).toEqual([
      "node-run 1/2: [unit] › b.test.ts blocked its worker's event loop 41.25 s (CPU AMD EPYC 7763 64-Core Processor); Vitest's worker RPC fails the run at 60 s (trap vitest-worker-blocked-60s)",
      "node-run 1/2: [unit] › c.test.ts blocked its worker's event loop 66 s (CPU unknown); Vitest's worker RPC fails the run at 60 s (trap vitest-worker-blocked-60s)",
    ]);
  });
});
