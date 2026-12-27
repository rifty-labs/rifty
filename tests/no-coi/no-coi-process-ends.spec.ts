// Each way a process ends, with events, ticks and timers already due to it: what still comes is
// Node's. As a child process, and as the project command itself, whose realm runs on.
// COI: tests/browser-unit/process-ends.spec.ts. Not as a command: an asynchronous throw, which crashes
// the Worker (compat process.md, "Handler dispatch and exit status in no-COI").
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { servePublishedAssets } from '../browser-unit/fixtures/published-assets.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const program = `${root}/tests/browser-unit/fixtures/process-ends.cjs`;
const sorted = (out: string) => out.split('\n').filter(Boolean).sort();
const lines = [
  'node ends.cjs',
  ...[
    'exit',
    'reallyExit',
    'signal',
    'exit, _exiting cleared',
    'listener throws',
    'caught',
    'called off',
  ].map((end) => `node ends.cjs ends "${end}"`),
];

test('no-COI: what still reaches a process that has ended: nothing, as in Node', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const node = await Promise.all(
    lines.map(
      (line) =>
        new Promise<{ line: string; code: number; out: string[] }>((done) =>
          execFile(
            '/bin/sh',
            [
              '-c',
              line.replace('ends.cjs', `'${program}'`).replace('node', `'${process.execPath}'`),
            ],
            (error, out) => done({ line, code: Number(error?.code ?? 0), out: sorted(out) }),
          ),
        ),
    ),
  );
  // From source each Worker requests hundreds of modules. Chromium refuses some when eight
  // children fork at once (#1798). Serve the published Worker.
  const workerUrl = (await servePublishedAssets(page, undefined, false)).workers.noCoiToolchain;
  await page.goto('/no-coi-harness.html');
  const rifty = await page.evaluate(
    async ({ root, lines, source, workerUrl }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl },
      });
      const project = sandbox.project({ root: '/app' });
      await project.fs.writeFile('ends.cjs', source);
      const runs: { line: string; code: number | null; out: string }[] = [];
      for (const line of lines) {
        const end = await project.run(line).completion;
        runs.push({ line, code: end.exitCode, out: end.stdout });
      }
      sandbox.dispose();
      return runs;
    },
    { root, lines, source: readFileSync(program, 'utf8'), workerUrl },
  );
  expect(rifty.map((run) => ({ ...run, out: sorted(run.out) }))).toEqual(node);
});

test('no-COI: a bin that ended leaves the page a live process', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      skipServiceWorker: true,
      storage: { persistence: 'ephemeral' },
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
      },
    });
    await sandbox.fs.mkdir('/app/node_modules/.bin', { recursive: true });
    const ends = {
      natural: '',
      exit: 'process.exit(3)',
      reallyExit: 'process.reallyExit(4)',
      signal: "process.kill(process.pid, 'SIGTERM')",
    };
    const runs: unknown[] = [];
    for (const [name, end] of Object.entries(ends)) {
      const binPath = `/app/node_modules/.bin/${name}`;
      await sandbox.fs.writeFile(`/app/${name}.cjs`, end);
      await sandbox.fs.writeFile(binPath, `#!/usr/bin/env node\nimport('../../${name}.cjs');\n`);
      const { exitCode } = await sandbox.toolchain.runBin({ cwd: '/app', binPath, args: [] });
      // A server of the page's, its client and a tick.
      const answer = await sandbox.runtime.eval(`await new Promise((done, fail) => {
        const http = require('node:http');
        const server = http.createServer((q, s) => s.end('served')).listen(4590, () =>
          http.get('http://localhost:4590', (r) =>
            r.on('data', (d) => { server.close(); process.nextTick(() => (String(d) === 'served' ? done() : fail(d))); }),
          ).on('error', fail));
      })`);
      runs.push([exitCode, answer]);
    }
    sandbox.dispose();
    return runs;
  }, root);
  const served = { ok: true };
  expect(seen).toMatchObject([
    [0, served],
    [3, served],
    [4, served],
    [143, served],
  ]);
});
