import { type ChildProcess, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { benchFiles, benchInputs } from '../../no-coi/fixtures/frontend-build-project.ts';

/**
 * The goal's scenario on the public composition (epic no-coi-composable-sandbox, README §FIT 5,
 * ADR-0720): a host on published packages (`fixtures/no-coi-frontend-build-consumer`, installed from
 * the packed tarballs by `workbench-packed-consumer.mjs`), bundled by its own Vite, served without
 * COOP/COEP, composes the frontend-build set, applies the snapshot the published producer makes of the
 * scenario's project (the bench's, `tools/perf/no-coi-build/project`: React, TypeScript,
 * `@gravity-ui/uikit`, Vite 7; its lock from the vendored `registry/no-coi-build`), writes the
 * project's files, `runBin vite build`: `dist/` byte-equal to Node's
 * (`frontend-build-bench-node-dist.mts`, the same registry).
 *
 * Expected to fail (`test.fail`) until the set is published: today the host's build cannot resolve
 * its three `@riftydev/sdk/no-coi/*` names. Playwright passes the inversion on any failure, so the
 * mark is set only on that one (`UNPUBLISHED`), after the snapshot is made: any other failure reds the
 * lane, and so does a pass (the mark at the end). The PR that publishes the ready set (map item 7,
 * design row 6) removes both marks and `UNPUBLISHED`. Each step logs what it saw.
 */
const UNPUBLISHED =
  /Missing "\.\/no-coi\/(?:page|frontend-build-worker|frontend-build-sw)" specifier in "@riftydev\/sdk" package/u;
const consumer = process.env.RIFTY_FRONTEND_BUILD_CONSUMER;
if (consumer === undefined) {
  throw new Error(
    'RIFTY_FRONTEND_BUILD_CONSUMER: the installed consumer (workbench-packed-consumer.mjs)',
  );
}
const repoRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const refusal = (feature: string, what: string, capability: string) =>
  `Not implemented: ${feature} (${what} is not in this sandbox: add the '${capability}' capability)`;
const node = JSON.parse(
  readFileSync(
    resolve(repoRoot, 'tests/no-coi/fixtures/frontend-build-bench-node-dist.json'),
    'utf8',
  ),
) as { inputs: Record<string, string>; dist: Record<string, string> };

function run(command: string, args: string[], cwd: string): Promise<string> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const read = (chunk: Buffer) => {
      output += chunk;
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', fail);
    child.on('close', (code) => {
      if (code === 0) done(output);
      else fail(new Error(`${command} ${args.join(' ')} exited ${code}\n${output}`));
    });
  });
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  await new Promise((done) => server.close(done));
  if (address === null || typeof address === 'string') throw new Error('no TCP port');
  return address.port;
}

/** Each step says how it ended: an expected failure passes, so the log is the evidence. */
async function step<T>(name: string, body: () => Promise<T>): Promise<T> {
  return test.step(name, async () => {
    const start = performance.now();
    const took = () => `${Math.round(performance.now() - start)} ms`;
    try {
      const value = await body();
      console.log(`[${name}] done, ${took()}`);
      return value;
    } catch (error) {
      console.log(`[${name}] ${took()}: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  });
}

let preview: ChildProcess | undefined;
test.afterEach(() => {
  preview?.kill();
});

// A timeout is not the expected failure (Playwright counts it `timedOut`): a hang reds the lane.
test('the frontend-build set from published packages, bundled by the page, builds the scenario React project from its snapshot as Node does', async ({
  page,
}) => {
  test.setTimeout(300_000);
  expect(node.inputs, 'inputs changed: re-run frontend-build-bench-node-dist.mts').toEqual(
    benchInputs(),
  );
  const vite = resolve(consumer, 'node_modules/.bin/vite');

  // First: the producer and the vendored registry are proven while the host's build is still red.
  const snapshot = await step('snapshot by the published producer', async () => {
    const workbench = resolve(consumer, 'node_modules/@riftydev/workbench');
    const manifest = JSON.parse(await readFile(resolve(workbench, 'package.json'), 'utf8'));
    const producer = pathToFileURL(resolve(workbench, manifest.exports['.'].import)).href;
    const dir = await mkdtemp(join(tmpdir(), 'rifty-frontend-build-'));
    try {
      const out = join(dir, 'snapshot.tar.gz');
      const baker = resolve(repoRoot, 'tests/no-coi/fixtures/frontend-build-snapshot.ts');
      const printed = await run(
        process.execPath,
        ['--import', 'tsx', baker, out, 'no-coi-build', producer],
        repoRoot,
      );
      // What the producer substituted or skipped, by name.
      console.log(
        printed
          .split('\n')
          .filter((line) => line.startsWith('npm: '))
          .join('\n'),
      );
      const { snapshotId } = JSON.parse(printed.trim().split('\n').at(-1) ?? '');
      return { snapshotId: snapshotId as string, archive: await readFile(out) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await step('host build (vite build)', () =>
    run(vite, ['build'], consumer).catch((error: Error) => {
      if (UNPUBLISHED.test(error.message)) {
        test.fail();
        console.log('Expected failure: the frontend-build set is not published');
      }
      throw error;
    }),
  );
  // Served beside the host's build, as an embedder serves its snapshot.
  await writeFile(resolve(consumer, 'dist/frontend-build-snapshot.tar.gz'), snapshot.archive);

  const origin = await step('preview without COOP/COEP', async () => {
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const server = spawn(
      vite,
      ['preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
      { cwd: consumer, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    preview = server;
    // Vite prints its address once it listens (colored: the port apart).
    await new Promise<void>((done, fail) => {
      let output = '';
      const read = (chunk: Buffer) => {
        output += chunk;
        if (stripVTControlCharacters(output).includes(origin)) done();
      };
      server.stdout.on('data', read);
      server.stderr.on('data', read);
      server.on('close', (code) => fail(new Error(`vite preview exited ${code}\n${output}`)));
    });
    const response = await fetch(origin);
    expect(response.ok).toBe(true);
    expect(response.headers.get('cross-origin-opener-policy')).toBeNull();
    expect(response.headers.get('cross-origin-embedder-policy')).toBeNull();
    return origin;
  });

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(origin);
  const result = await step('scenario', () =>
    page.evaluate(
      (input) =>
        (
          globalThis as unknown as {
            frontendBuild(input: { snapshotId: string; files: Record<string, string> }): Promise<{
              crossOriginIsolated: boolean;
              backend: string;
              exitCode: number;
              stderr: string;
              dist: Record<string, string>;
              install: string;
            }>;
          }
        ).frontendBuild(input),
      { snapshotId: snapshot.snapshotId, files: benchFiles },
    ),
  );
  console.log(`[scenario] rifty's stderr:\n${result.stderr}`);
  await step('dist and composition', async () => {
    expect(errors).toEqual([]);
    expect(result.crossOriginIsolated).toBe(false);
    expect(result.backend).toBe('memory');
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.dist).toEqual(node.dist);
    expect(result.install).toBe(refusal('sandbox.toolchain.install', 'npm install', 'npm-install'));
  });
  test.fail(); // Passed: the set is published, so this reds until both marks are gone.
});
