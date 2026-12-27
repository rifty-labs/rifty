import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { unpack } from 'msgpackr/unpack';
import { manifest } from './fixtures/npm-express/oracle.ts';
import { blockExternalRequests, serve, setup } from './fixtures/npm-express/scenario.ts';
import { inWorkbench } from './fixtures/npm-express/workbench.ts';
import { assets } from './fixtures/pnpm-express/assets.ts';
import { replay } from './fixtures/pnpm-express/registry.ts';

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/pnpm-express/${name}`, import.meta.url), 'utf8');
const inspect = fixture('inspect.cjs');
// `--require ../links.cjs` logs every `link` call of pnpm and its workers; `links-taken.cjs` reads them.
const counter = {
  'links.cjs': fixture('links.cjs'),
  'links-taken.cjs': fixture('links-taken.cjs'),
};
const counted = ['--require', '../links.cjs'];
type Run = (args: string[], expectedExit?: number) => Promise<{ stdout: string; stderr: string }>;

// Load decides pnpm's slow-request warning (over 10 s, npm-resolver lib/fetch.js)
// and slow-tarball warning (over 1 s below 50 KiB/s, tarball-fetcher
// lib/remoteTarballFetcher.js). Both hosts turn them off.
const workspace = 'fetchMinSpeedKiBps: 0\nfetchWarnTimeoutMs: 3600000\n';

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

async function sequence(
  dir: string,
  node: Run,
  cli: string,
  takeRequests: () => string[],
  pre: string[] = [],
) {
  async function install(phase: string, args: string[]) {
    const result = await test.step(phase, () =>
      node([...pre, cli, ...args], phase === 'stale' ? 1 : 0));
    expect(result.stderr).toBe('');
    if (phase === 'stale') expect(result.stdout).toContain('[ERR_PNPM_OUTDATED_LOCKFILE]');
    else expect(result.stdout).toContain('using pnpm v11.5.2\n');
    const requests = takeRequests();
    const links = pre.length ? JSON.parse((await node(['../links-taken.cjs'])).stdout) : undefined;
    return test.step(`inspect ${phase}`, async () => {
      const { stdout, stderr } = await node(['../inspect.cjs', phase]);
      expect(stderr).toBe('');
      const { linked, index, ...project } = JSON.parse(stdout);
      return {
        project,
        linked,
        links,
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

/** Native pnpm in `dir` (project `dir/app`), its env given, through {@link sequence}. */
async function native(
  dir: string,
  env: NodeJS.ProcessEnv,
  registry: Awaited<ReturnType<typeof replay>>,
  pre: string[] = [],
) {
  // Keep optional modules from resolving through the repository's node_modules.
  const root = join(dir, 'package');
  await test.step('stage Node pnpm', async () =>
    cpSync(resolve('tests/node_modules/pnpm'), root, { recursive: true, dereference: true }));
  const cwd = join(dir, 'app');
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'package.json'), manifest);
  writeFileSync(join(cwd, 'serve.cjs'), serve);
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), workspace);
  writeFileSync(join(dir, 'inspect.cjs'), inspect);
  for (const [name, text] of Object.entries(counter)) writeFileSync(join(dir, name), text);
  const run: Run = (args, expectedExit = 0) =>
    new Promise((resolve, reject) => {
      execFile(
        process.execPath,
        args,
        { cwd, env, timeout: 60_000, maxBuffer: 2 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error ? error.code !== expectedExit : expectedExit !== 0)
            reject(error ?? new Error(`Unexpected success: ${stdout}`));
          else resolve({ stdout, stderr });
        },
      );
    });
  return sequence(dir, run, join(root, 'bin/pnpm.mjs'), registry.takeRequests, pre);
}

test('original pnpm installs Express, repeats, restores frozen and serves in Workbench', async ({
  page,
}) => {
  test.setTimeout(600_000);
  expect(process.version).toBe('v24.16.0');
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-express-'));
  const outdir = mkdtempSync(resolve('node_modules/pnpm-workers-'));
  const shmDir = mkdtempSync(join(tmpdir(), 'pnpm-express-shm-'));
  const home = `/dev/shm/rifty-pnpm-express-${randomUUID()}`;
  const mask = process.umask(0o022);
  const registry = await replay(dir);
  try {
    const expected = await test.step('Node', () => native(dir, registry.env, registry));
    // The same on two devices, where native pnpm copies as in rifty: rifty's project is the root of
    // its own mount (pnpm keeps the store in HOME); native needs the explicit dir to stay on `/dev/shm`.
    const twoDevices = await test.step('Node, store on another device', async () => {
      mkdirSync(home);
      const store = join(home, '.local/share/pnpm/store');
      const env = { ...registry.env, HOME: home, pnpm_config_store_dir: store };
      return native(shmDir, env, registry, counted);
    });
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
        {
          ...input,
          unpack: `${input.unpack}fs.writeFileSync('app/pnpm-workspace.yaml',${JSON.stringify(workspace)});
for(const [n,t] of Object.entries(${JSON.stringify(counter)}))fs.writeFileSync(n,t);\n`,
          registryUrl: registry.registryUrl,
          workerAssets: await assets(outdir),
        },
        (node) =>
          sequence(
            dir,
            (args, exit) => node(args.join(' '), exit),
            '/tmp/npm/bin/pnpm.mjs',
            registry.takeRequests,
            counted,
          ),
      ));
    expect(external).toEqual([]);
    expect(registry.takeRequests()).toEqual([]);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    expect(actual.answer).toEqual(expected.answer);
    const phases = ['cold', 'repeat', 'stale', 'frozen'] as const;
    for (const phase of phases) {
      const [guest, node] = [actual[phase].links, twoDevices[phase].links];
      console.log(
        `link calls, ${phase}: Workbench ${JSON.stringify(guest)}, Node ${JSON.stringify(node)}`,
      );
    }
    for (const phase of phases) {
      const { linked, links, ...guest } = actual[phase];
      const { linked: nativeLinks, ...oracle } = expected[phase];
      const { linked: copied, links: nativeCalls, ...twoDevice } = twoDevices[phase];
      if (phase !== 'cold') expect(oracle.requests).toEqual([]);
      expect(oracle.project.contentFiles).toBe(526);
      expect(guest, phase).toEqual(oracle);
      expect(twoDevice, phase).toEqual(oracle);
      // Memory VFS copies store content (backlog/runtime-js/fs-hard-links.md), as Node on two devices.
      expect(nativeLinks).toBe(phase === 'stale' ? 0 : 563);
      expect([linked, copied]).toEqual([0, 0]);
      // Each worker that imports: its first two links answer EXDEV, it copies the rest (as Node
      // there); how many workers import varies by install and machine (pnpm's pool: up to CPUs - 1).
      const importing = phase === 'cold' || phase === 'frozen' ? ['sync EXDEV ×2'] : [];
      expect([Object.keys(links.workers), Object.keys(nativeCalls.workers)], phase).toEqual([
        importing,
        importing,
      ]);
      // pnpm's store-path probes (Node: none, its store dir is explicit): HOME, `/`, `/home` off the
      // project's mount (`EXDEV`), `/home/project` and `/home/project/app` on it (`EPERM`).
      expect([links.main.toSorted(), nativeCalls.main], phase).toEqual([
        [...Array(2).fill('promise EPERM'), ...Array(3).fill('promise EXDEV')],
        [],
      ]);
    }
  } finally {
    process.umask(mask);
    registry.close();
    rmSync(outdir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
    rmSync(shmDir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
