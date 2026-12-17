import { inNode } from '../../packages/isolate-host/tests/closure-files.ts';
import {
  type OracleStep,
  type Pin,
  STEPS,
  type StepId,
  browserMasks,
  masked,
  observed,
  outPath,
  pinOf,
  runOracle,
} from '../../packages/isolate-host/tests/zlib-scenario.ts';
import { compareDiff, diffFiles, diffProgram } from '../browser-unit/fixtures/zlib-diff.ts';
import { STEP_URL, UNPACK, serveSteps } from '../browser-unit/fixtures/zlib-scenario.ts';
import { LOCKED_GLOBAL_PROBE, workerFromProbe } from './fixtures/locked-global.ts';
import { type Page, expect, test } from './fixtures/test.ts';

// node:zlib goal carrier (backlog epics/node-zlib-on-every-host/map.md item 1), no-COI SDK host
// (Chromium): one sandbox, each step's workspace unpacked by a guest `node` to `/zs/z<id>`, run as
// `project({ root }).run('node <step> <out>')` against live `node <step>` over the same files.
// COI Workbench twin: tests/browser-unit.

/** The completion's `error`, its `stack` under `browserMasks`. */
type Failure = Readonly<Record<string, string>>;
interface SdkPin extends Pin {
  readonly status: string;
  readonly worker: string;
  readonly effects: unknown;
  readonly failure: Failure | null;
}
const root = process.cwd().replaceAll('\\', '/');
const masks = browserMasks(root);
let oracle: ReadonlyMap<StepId, OracleStep> | undefined;
const oracleOf = (): ReadonlyMap<StepId, OracleStep> => {
  oracle ??= runOracle();
  return oracle;
};
let page: Page;

interface SdkRun {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly status: string;
  readonly worker: string;
  readonly effects: unknown;
  readonly failure: Failure | null;
  readonly file: number[] | null;
}

async function inSdk(step: { id: string; program: string }, out: string): Promise<SdkPin> {
  const r = await page.evaluate(
    async ({ url, id, program, out, unpack }): Promise<SdkRun> => {
      interface Outcome {
        stdout: string;
        stderr: string;
        exitCode: number | null;
        status: string;
        worker: string;
        effects: unknown;
        error?: Record<string, string>;
      }
      const sandbox = (globalThis as Record<string, unknown>).__zlibScenario as {
        fs: {
          writeFile(p: string, d: Uint8Array | string): Promise<void>;
          readFile(p: string): Promise<Uint8Array>;
        };
        project(o: { root: string }): { run(line: string): { completion: Promise<Outcome> } };
      };
      const body = new Uint8Array(await (await fetch(url)).arrayBuffer());
      await sandbox.fs.writeFile(`/zs/z${id}.bin`, body);
      await sandbox.fs.writeFile('/zs/zunpack.cjs', unpack);
      const unpacked = await sandbox
        .project({ root: '/zs' })
        .run(`node zunpack.cjs z${id}.bin z${id}`).completion;
      if (unpacked.exitCode !== 0) throw new Error(`unpack: ${unpacked.stderr}`);
      const done = await sandbox.project({ root: `/zs/z${id}` }).run(`node ${program} ${out}`)
        .completion;
      let file: number[] | null = null;
      try {
        file = Array.from(await sandbox.fs.readFile(`/zs/z${id}/${out}`));
      } catch {}
      const e = done.error;
      return {
        stdout: done.stdout,
        stderr: done.stderr,
        exitCode: done.exitCode,
        status: done.status,
        worker: done.worker,
        effects: done.effects,
        failure: e === undefined ? null : { ...e },
        file,
      };
    },
    {
      url: `${STEP_URL}${step.id}`,
      id: step.id,
      program: step.program,
      out,
      unpack: UNPACK,
    },
  );
  const pin = pinOf(
    observed({ ...r, file: r.file === null ? undefined : Uint8Array.from(r.file) }),
    masks,
  );
  const failure =
    r.failure === null
      ? null
      : Object.fromEntries(
          Object.entries(r.failure).map(([k, v]) => [k, k === 'stack' ? masked(v, masks) : v]),
        );
  return { ...pin, status: r.status, worker: r.worker, effects: r.effects, failure };
}

test.describe('node:zlib goal scenario vs Node (no-COI SDK)', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(300_000);
    page = await browser.newPage();
    await serveSteps(
      page,
      () =>
        new Map<string, { files: ReadonlyMap<string, Uint8Array> }>([
          ...oracleOf(),
          ['diff', { files: diffFiles }],
        ]),
    );
    await page.goto('/no-coi-harness.html');
    await page.evaluate(async (root) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      (globalThis as Record<string, unknown>).__zlibScenario = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
    }, root);
  });
  test.afterAll(async () => {
    await page.evaluate(() =>
      ((globalThis as Record<string, unknown>).__zlibScenario as { dispose(): void }).dispose(),
    );
    await page.close();
  });

  test('zlib-diff vs Node', async () => {
    compareDiff(await inSdk({ id: 'diff', program: diffProgram }, 'none'));
  });

  for (const step of STEPS) {
    test(`${step.id} ${step.title}`, async () => {
      test.setTimeout(300_000);
      const s = oracleOf().get(step.id);
      if (s === undefined) throw new Error(`no oracle for ${step.id}`);
      const files = new Map(s.files);
      files.set('probe.cjs', Buffer.from(LOCKED_GLOBAL_PROBE));
      const probe = inNode(files, step.program, outPath(step), ['--require', './probe.cjs']);
      expect(probe.exitCode, probe.stderr).toBe(0);
      const rifty = await inSdk(step, outPath(step));
      const node = {
        ...pinOf(observed(s.node)),
        status: 'exited',
        worker: workerFromProbe(probe.stderr),
        effects: { applied: step.output ? 'yes' : 'no', persistence: 'flushed' },
        failure: null,
      };
      expect(rifty).toEqual(node);
    });
  }
});
