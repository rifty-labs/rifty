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
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { unpack } from 'msgpackr/unpack';
import { buildWorkbenchWorkerGraph } from '../../tools/publishing/build-workbench-assets.mjs';
import { manifest } from './fixtures/npm-express/oracle.ts';
import { blockExternalRequests, serve, setup } from './fixtures/npm-express/scenario.ts';
import { inWorkbench } from './fixtures/npm-express/workbench.ts';
import { replay } from './fixtures/pnpm-express/registry.ts';

const inspect = readFileSync(
  new URL('./fixtures/pnpm-express/inspect.cjs', import.meta.url),
  'utf8',
);
type Run = (args: string[], expectedExit?: number) => Promise<{ stdout: string; stderr: string }>;

// Open each snapshot with native SQLite. Compare logical records, independent of
// physical page order and the time pnpm verified each file.
function storeIndex(dir: string, bytes: string) {
  const path = join(mkdtempSync(join(dir, 'snapshot-')), 'index.db');
  writeFileSync(path, Buffer.from(bytes, 'base64'));
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    expect(db.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
    const rows = db.prepare('SELECT key, data FROM package_index ORDER BY key').all();
    expect(rows).toHaveLength(65);
    return rows.map(({ key, data }) => {
      const record = unpack(data as Uint8Array) as {
        files: Record<string, { checkedAt?: number }>;
      };
      for (const file of Object.values(record.files)) {
        if (!Number.isSafeInteger(file.checkedAt) || !file.checkedAt)
          throw Error('invalid checkedAt');
        file.checkedAt = undefined;
      }
      return [key, record];
    });
  } finally {
    db.close();
  }
}

// pnpm ends progress at importing_done, before waitTillAllFetchingsFinish.
// With nothing to import even the last reused count is a sample. Native Node
// reported 3, 19, 32 and 65 for the same tree. Check the entire line and range.
function output(stdout: string, phase: string) {
  const text = stdout
    .replace(/^Progress: resolved \d+, reused \d+, downloaded \d+, added \d+\n/gm, '')
    .replace(
      /^Done in (?:\d+m )?\d+(?:\.\d+)?(?:ms|s|m) using pnpm /m,
      'Done in <time> using pnpm ',
    );
  // pnpm starts its update check concurrently. Its complete box can even follow Done.
  if (phase === 'cold') {
    const notice = text.match(/\n {3}╭─+╮\n(?: {3}│[^\n]*│\n)+ {3}╰─+╯\n\n/)?.[0];
    if (!notice) throw Error(`Missing pnpm update notice: ${text}`);
    expect(notice).toContain('Update available! 11.5.2 → 12.29.0');
    return { notice, install: text.replace(notice, '') };
  }
  if (phase !== 'repeat') return text;
  const done = /^Progress: resolved 65, reused (\d+), downloaded 0, added 0, done$/m;
  expect(text).toMatch(done);
  return text.replace(done, (line, count: string) => {
    expect(Number(count)).toBeLessThanOrEqual(65);
    return line.replace(/reused \d+/, 'reused <sample>');
  });
}

async function sequence(dir: string, node: Run, cli: string, takeRequests: () => string[]) {
  async function install(phase: string, args: string[]) {
    const result = await test.step(phase, () => node([cli, ...args], phase === 'stale' ? 1 : 0));
    expect(result.stderr).toBe('');
    if (phase === 'stale') expect(result.stdout).toContain('[ERR_PNPM_OUTDATED_LOCKFILE]');
    else expect(result.stdout).toContain('using pnpm v11.5.2\n');
    const requests = takeRequests();
    return test.step(`inspect ${phase}`, async () => {
      const { stdout, stderr } = await node(['../inspect.cjs', phase]);
      expect(stderr).toBe('');
      const { linked, index, ...project } = JSON.parse(stdout);
      return {
        project,
        linked,
        index: storeIndex(dir, index),
        requests,
        stdout: output(result.stdout, phase),
        stderr: result.stderr,
      };
    });
  }
  const cold = await install('cold', ['add', 'express']);
  const repeat = await install('repeat', ['add', 'express']);
  const restore = ['install', '--frozen-lockfile'];
  const stale = await install('stale', restore);
  expect(stale.project.lock).toBe(repeat.project.lock);
  const frozen = await install('frozen', restore);
  const { stdout, stderr } = await test.step('serve', () => node(['serve.cjs']));
  return { cold, repeat, stale, frozen, answer: { stdout, stderr } };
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

test('only one conditional refetch of shared pnpm metadata may vary between hosts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-requests-'));
  const registry = await replay(dir);
  try {
    const get = async (path: string, since?: string) => {
      const response = await fetch(registry.registryUrl + path, {
        headers: since ? { 'If-Modified-Since': since } : {},
      });
      expect(response.status).toBe(200);
      await response.arrayBuffer();
    };
    const path = '/get-intrinsic';
    const since = 'Tue, 30 Sep 2025 16:34:34 GMT';
    await get(path);
    const single = registry.takeRequests();
    expect(single).toEqual([`GET ${path}`]);
    await get(path);
    await get(path, since);
    expect(registry.takeRequests()).toEqual(single);

    await get(path, since);
    expect(registry.takeRequests).toThrow(/Unexpected request/);
    await get(path);
    await get(path, since);
    await get(path, since);
    expect(registry.takeRequests).toThrow(/Unexpected request/);
    const tarball = '/get-intrinsic/-/get-intrinsic-1.3.0.tgz';
    for (const [url, validator] of [
      [path, undefined],
      [path, new Date(0).toUTCString()],
      ['/wrappy', 'Thu, 22 Jun 2023 16:34:09 GMT'], // only once depends on wrappy
      [tarball, undefined],
      [tarball, since],
    ] as const) {
      await get(url);
      await get(url, validator);
      expect(registry.takeRequests).toThrow(/Unexpected request/);
    }
  } finally {
    registry.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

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
    await test.step('stage Node pnpm', async () =>
      cpSync(resolve('tests/node_modules/pnpm'), root, { recursive: true, dereference: true }));
    const cwd = join(dir, 'app');
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'package.json'), manifest);
    writeFileSync(join(cwd, 'serve.cjs'), serve);
    writeFileSync(join(dir, 'inspect.cjs'), inspect);
    const native: Run = (args, expectedExit = 0) =>
      new Promise((resolve, reject) => {
        execFile(
          process.execPath,
          args,
          {
            cwd,
            env: registry.env,
            timeout: 60_000,
            maxBuffer: 2 * 1024 * 1024,
          },
          (error, stdout, stderr) => {
            if (error ? error.code !== expectedExit : expectedExit !== 0)
              reject(error ?? new Error(`Unexpected success: ${stdout}`));
            else resolve({ stdout, stderr });
          },
        );
      });
    const expected = await test.step('Node', () =>
      sequence(dir, native, join(root, 'bin/pnpm.mjs'), registry.takeRequests));
    expect(registry.takeRequests()).toEqual([]);
    expect(expected.answer).toEqual({ stdout: '200 hello express\n', stderr: '' });
    expect(expected.cold.requests).toEqual([...registry.entries.keys()].sort());
    const tarballs = expected.cold.requests.filter((key) => key.endsWith('.tgz'));
    expect(tarballs).toHaveLength(65);
    const external = await blockExternalRequests(page);
    const input = await setup(page, dir, inspect);
    const actual = await test.step('Workbench', async () =>
      inWorkbench(
        page,
        { ...input, registryUrl: registry.registryUrl, workerAssets: await assets(outdir) },
        (node) =>
          sequence(
            dir,
            (args, exit) => node(args.join(' '), exit),
            '/tmp/npm/bin/pnpm.mjs',
            registry.takeRequests,
          ),
      ));
    expect(external).toEqual([]);
    expect(registry.takeRequests()).toEqual([]);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    expect(actual.answer).toEqual(expected.answer);
    for (const phase of ['cold', 'repeat', 'stale', 'frozen'] as const) {
      const { linked, ...guest } = actual[phase];
      const { linked: nativeLinks, ...oracle } = expected[phase];
      if (phase !== 'cold') expect(oracle.requests).toEqual([]);
      expect(oracle.project.contentFiles).toBe(526);
      expect(guest, phase).toEqual(oracle);
      // Memory VFS copies store content (backlog/runtime-js/fs-hard-links.md).
      expect(nativeLinks).toBe(phase === 'stale' ? 0 : 563);
      expect(linked).toBe(0);
    }
  } finally {
    process.umask(mask);
    registry.close();
    rmSync(outdir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
