import { execFile } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { buildWorkbenchWorkerGraph } from '../../tools/publishing/build-workbench-assets.mjs';
import { manifest } from './fixtures/npm-express/oracle.ts';
import { serve, setup } from './fixtures/npm-express/scenario.ts';
import { inWorkbench } from './fixtures/npm-express/workbench.ts';
import { replay } from './fixtures/pnpm-express/registry.ts';

const inspect = readFileSync(
  new URL('./fixtures/pnpm-express/inspect.cjs', import.meta.url),
  'utf8',
);
type Run = (args: string[]) => Promise<{ stdout: string; stderr: string }>;

async function sequence(node: Run, cli: string, hits: string[]) {
  async function install(args: string[], remove = false) {
    const result = await node([cli, 'install', ...args]);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('using pnpm v11.5.2\n');
    const { stdout } = await node(remove ? ['../inspect.cjs', 'remove'] : ['../inspect.cjs']);
    const { linked, index, ...project } = JSON.parse(stdout);
    return { project, linked, index, requests: hits.splice(0).sort() };
  }
  const cold = await install(['express']);
  const repeat = await install(['express'], true);
  const frozen = await install(['--frozen-lockfile']);
  const answer = await node(['serve.cjs']);
  return { cold, repeat, frozen, answer: answer.stdout };
}

// The Vite dev graph loads thousands of modules for each pnpm Worker.
// Serve the production ESM graph from a fresh, Vite-ignored directory.
async function assets(outdir: string) {
  const { workerResult, entryOutputs, wasmSources } = await buildWorkbenchWorkerGraph({
    outdir,
    includeNoCoiToolchain: false,
    footer: '',
  });
  for (const file of workerResult.outputFiles) writeFileSync(file.path, file.contents);
  for (const [name, source] of Object.entries(wasmSources))
    copyFileSync(source, join(outdir, name));
  const base = `/@fs${outdir.replaceAll('\\', '/')}/`;
  return {
    workers: {
      owner: base + entryOutputs['owner-worker'],
      kernel: base + entryOutputs['kernel-worker'],
      node: base + entryOutputs['node-worker'],
      devServer: base + entryOutputs['dev-server-worker'],
      typescript: base + entryOutputs['typescript-worker'],
    },
    wasm: { sqlite: `${base}sql-wasm.wasm` },
  };
}

test('original pnpm installs Express, repeats, restores frozen and serves in Workbench', async ({
  page,
}) => {
  test.setTimeout(600_000);
  expect(process.version).toBe('v24.16.0');
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-express-'));
  const outdir = mkdtempSync(resolve('node_modules/pnpm-workers-'));
  const mask = process.umask(0o022);
  const registry = await replay(dir);
  try {
    // Keep optional modules from resolving through the repository's node_modules.
    const root = join(dir, 'package');
    cpSync(resolve('tests/node_modules/pnpm'), root, { recursive: true, dereference: true });
    const cwd = join(dir, 'app');
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'package.json'), manifest);
    writeFileSync(join(cwd, 'serve.cjs'), serve);
    writeFileSync(join(dir, 'inspect.cjs'), inspect);
    // execFile rejects non-zero exits; inWorkbench checks both the shell and guest exits.
    const expected = await sequence(
      (args) =>
        promisify(execFile)(process.execPath, args, { cwd, env: registry.env, timeout: 60_000 }),
      join(root, 'bin/pnpm.mjs'),
      registry.hits,
    );
    expect(expected.answer).toBe('200 hello express\n');
    expect(expected.cold.requests).toEqual([...registry.entries.keys()].sort());
    const tarballs = expected.cold.requests.filter((key) => key.endsWith('.tgz'));
    expect(tarballs).toHaveLength(65);
    const input = await setup(page, root, inspect);
    const actual = await inWorkbench(
      page,
      { ...input, registryUrl: registry.registryUrl, workerAssets: await assets(outdir) },
      (node) => sequence((args) => node(args.join(' ')), '/tmp/npm/bin/pnpm.mjs', registry.hits),
    );
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    expect(actual.answer).toBe(expected.answer);
    for (const phase of ['cold', 'repeat', 'frozen'] as const) {
      expect(actual[phase].project, phase).toEqual(expected[phase].project);
      // Known differences in store identity and index visibility (package-tooling.md).
      expect(expected[phase]).toMatchObject({
        linked: 563,
        index: true,
        project: { contentFiles: 526 },
      });
      expect(actual[phase]).toMatchObject({ linked: 0, index: false });
      if (phase === 'cold') expect(actual[phase].requests).toEqual(expected[phase].requests);
      else {
        expect(expected[phase].requests).toEqual([]);
        expect(actual[phase].requests).toEqual(tarballs);
      }
    }
  } finally {
    process.umask(mask);
    registry.close();
    rmSync(outdir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
