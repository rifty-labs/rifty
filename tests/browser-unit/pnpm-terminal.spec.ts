import { execFile } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { type Page, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import {
  collectLockTarballs,
  prefetchLockTarballs,
  readCached,
} from '../../tools/registry/src/lock-tarballs.ts';
import { TARBALL_CACHE_DIR, registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import semver from '../integration/fixtures/registry/semver-7.8.4.json' with { type: 'json' };
import { bootOwner, closeOwner, gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';
import { extractNpm } from './fixtures/npm-express/oracle.ts';
import { blockExternalRequests, serve } from './fixtures/npm-express/scenario.ts';
import { assets } from './fixtures/pnpm-express/assets.ts';
import { replay } from './fixtures/pnpm-express/registry.ts';

const files = {
  'package.json': `${JSON.stringify({ name: 'app', private: true, dependencies: { semver: semver.version }, scripts: { probe: 'pnpm --version && node hello.cjs && semver 1.2.3' } })}\n`,
  'pnpm-workspace.yaml': 'preferSymlinkedExecutables: true\n',
  'hello.cjs': "console.log('hello from node')",
  'serve.cjs': serve,
  'inspect.cjs': readFileSync(
    new URL('./fixtures/pnpm-express/inspect.cjs', import.meta.url),
    'utf8',
  ),
};

async function terminalRegistry(entries: Map<string, Buffer>) {
  const upstream = registryUpstream({});
  const locks = collectLockTarballs(['tests/registry-locks/bu-pnpm'], upstream);
  await prefetchLockTarballs(locks, upstream, TARBALL_CACHE_DIR);
  const pnpm = locks.get('/pnpm/-/pnpm-11.5.2.tgz');
  if (!pnpm) throw Error('Missing pnpm fixture lock');
  const bytes = readCached(TARBALL_CACHE_DIR, pnpm);
  if (!bytes) throw Error('Missing verified pnpm tarball');
  entries.set(`GET ${pnpm.path}`, Buffer.from(bytes));
  const dist = { tarball: semver.dist.upstreamTarball, integrity: semver.dist.upstreamIntegrity };
  entries.set(
    'GET /semver',
    Buffer.from(
      JSON.stringify({
        name: 'semver',
        'dist-tags': { latest: semver.version },
        time: { [semver.version]: '2026-06-09T23:50:03.612Z' },
        versions: { [semver.version]: { ...semver, dist } },
      }),
    ),
  );
  entries.set(
    `GET ${new URL(dist.tarball).pathname}`,
    readFileSync('tests/integration/fixtures/registry/semver-7.8.4.tgz'),
  );
}

const terminalUrl = `/@fs${process.cwd().replaceAll('\\', '/')}/packages/terminal/src/index.ts`;

// npm and pnpm never await their update checks (npm cli/entry.js, pnpm main's
// checkForUpdates), so a notice and its request may or may not arrive. Both
// hosts turn the checks off. pnpm-express.spec.ts covers pnpm's notice.
const quiet = { npm_config_update_notifier: 'false', pnpm_config_update_notifier: 'false' };

type Chunk = [text: string, stream: 'stdout' | 'stderr'];
type Run = (line: string) => Promise<Chunk[]>;

// Compare what the user sees: rifty's terminal widget renders the output at
// 80×24, the size Workbench runs commands at. Spinners, progress redraws and
// line clears settle there. Elapsed time is the one normalized value.
async function screen(page: Page, chunks: Chunk[]) {
  const text = await page.evaluate(
    async ({ url, chunks }) => {
      const { RiftyTerminal } = await import(/* @vite-ignore */ url);
      const terminal = new RiftyTerminal({ onInput: () => {} });
      try {
        for (const [text, stream] of chunks) terminal.write(text, stream);
        return (await terminal.snapshotBufferSettled()) as string;
      } finally {
        terminal.dispose();
      }
    },
    { url: terminalUrl, chunks },
  );
  const lines = stripVTControlCharacters(text)
    .split(/\r?\n/)
    .map((line) => line.trimEnd());
  while (lines.at(-1) === '') lines.pop();
  return lines.join('\n').replace(/ in (?:\d+m )?\d+(?:\.\d+)?(?:ms|s|m)\b/g, ' in <time>');
}

async function sequence(
  page: Page,
  run: Run,
  takeRequests: () => string[],
  reopen?: () => Promise<void>,
) {
  const shown = async (line: string) => screen(page, await run(line));
  const install = await shown('npm install -g pnpm@11.5.2');
  const globalRequests = takeRequests();
  const add = await shown('pnpm add express');
  const requests = takeRequests();
  const script = await shown('pnpm run probe');
  const exec = await shown('pnpm exec semver 1.2.3');
  const before = await shown('node serve.cjs');
  await reopen?.();
  const version = await shown('pnpm --version');
  const after = await shown('node serve.cjs');
  const stdout = async (line: string) => {
    const chunks = await run(line);
    expect(chunks.filter(([text, stream]) => stream === 'stderr' && text)).toEqual([]);
    return chunks.map(([text]) => text).join('');
  };
  const prefix = (await stdout('npm prefix -g')).trim();
  const { tree, lock, global } = JSON.parse(await stdout(`node inspect.cjs tree ${prefix}`));
  expect(takeRequests()).toEqual([]);
  const screens = { install, add, script, exec, before, version, after };
  return { ...screens, globalRequests, requests, tree, lock, global };
}

test('global pnpm installs Express, runs a project bin and survives a Workbench reopen', async ({
  page,
}) => {
  // ≥2× projected queue time: 156 s local alone × 1.06 CI/local for pnpm-express (PR #917).
  test.setTimeout(360_000);
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-terminal-'));
  const outdir = mkdtempSync(resolve('node_modules/pnpm-workers-'));
  const mask = process.umask(0o022);
  const registry = await replay(dir);
  try {
    await terminalRegistry(registry.entries);
    extractNpm(dir);
    // Node derives the global prefix from its executable. Contain it in this test.
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    copyFileSync(process.execPath, join(bin, 'node'));
    symlinkSync('../package/bin/npm-cli.js', join(bin, 'npm'));
    symlinkSync('/bin/sh', join(bin, 'sh'));
    const cwd = join(dir, 'app');
    mkdirSync(cwd);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
    const external = await blockExternalRequests(page);
    await gotoHarness(page);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    // Node behind a pseudo-terminal of the same size, like a user's shell.
    const expected = await test.step('Node', () =>
      sequence(
        page,
        async (line) => {
          const { stdout, stderr } = await promisify(execFile)(
            '/usr/bin/script',
            ['-q', '-e', '-c', `/usr/bin/stty cols 80 rows 24 && exec ${line}`, '/dev/null'],
            {
              cwd,
              env: { ...registry.env, ...quiet, PATH: bin },
              timeout: 60_000,
              maxBuffer: 8 * 1024 * 1024,
            },
          );
          expect(stderr).toBe('');
          return [[stdout, 'stdout']];
        },
        registry.takeRequests,
      ));
    expect(expected.tree).toContainEqual([
      'node_modules/.bin/semver',
      0o777,
      'link',
      '../.pnpm/semver@7.8.4/node_modules/semver/bin/semver.js',
    ]);
    expect(expected.global).toContainEqual([
      'bin/pnpm',
      0o777,
      'link',
      '../lib/node_modules/pnpm/bin/pnpm.mjs',
    ]);
    expect(expected).toMatchObject({
      install: '\nadded 1 package in <time>',
      add: [
        'Packages: +66',
        '+'.repeat(66),
        'Progress: resolved 66, reused 0, downloaded 66, added 66, done',
        '',
        'dependencies:',
        '+ express 5.3.0',
        '+ semver 7.8.4',
        '',
        'Done in <time> using pnpm v11.5.2',
      ].join('\n'),
      script: '$ pnpm --version && node hello.cjs && semver 1.2.3\n11.5.2\nhello from node\n1.2.3',
      exec: '1.2.3',
      before: '200 hello express',
      version: '11.5.2',
      after: '200 hello express',
      globalRequests: ['GET /pnpm', 'GET /pnpm/-/pnpm-11.5.2.tgz'],
    });
    const image = buildNpmImage();
    await page
      .context()
      .route('**/assets/npm.bin', (route) =>
        route.fulfill({ body: image, contentType: 'application/octet-stream' }),
      );
    const options = {
      workspaceId: 'pnpm-terminal',
      template: 'hidden-empty',
      persistence: 'required',
      namespace: 'pnpm-terminal',
      npmImageUrl: '/assets/npm.bin',
      registryOrigin: registry.origin,
      registryUrl: registry.registryUrl,
      workerAssets: await assets(outdir),
    } as const;
    await bootOwner(page, options);
    try {
      // Workbench seeds its own Git repository and root manifest. Start with
      // the same unmodified app directory and PATH-based commands on both hosts.
      const open = (initial: boolean) =>
        page.evaluateHandle(
          async ({ url, initial, files }) => {
            const f = await import(/* @vite-ignore */ url);
            if (initial)
              for (const [name, text] of Object.entries(files)) {
                await f.writeProjectText(`/scratch/app/${name}`, text);
              }
            return f.currentProject().terminals.open();
          },
          { url: sealedWorkbenchFixtureUrl, initial, files },
        );
      let terminal = await open(true);
      const run: Run = async (line) => {
        const result = await terminal.evaluate(async (t, line) => {
          const chunks: [string, 'stdout' | 'stderr'][] = [];
          const detach = t.attach((s: string, stream: 'stdout' | 'stderr') => {
            chunks.push([s, stream]);
          });
          try {
            const command = t.run(line);
            const exit = await command.exited;
            await command.close();
            return { chunks, code: exit.code };
          } finally {
            detach();
          }
        }, line);
        expect(result.code, result.chunks.map(([text]) => text).join('')).toBe(0);
        return result.chunks;
      };
      const enter = async () => {
        await run('cd app');
        await run(
          `export ${Object.entries(quiet)
            .map(([k, v]) => `${k}=${v}`)
            .join(' ')}`,
        );
      };
      await enter();
      const actual = await sequence(page, run, registry.takeRequests, async () => {
        await terminal.dispose();
        await closeOwner(page);
        await bootOwner(page, options);
        terminal = await open(false);
        await enter();
      });
      await terminal.dispose();
      expect(actual).toEqual(expected);
      expect(external).toEqual([]);
    } finally {
      await closeOwner(page);
    }
  } finally {
    process.umask(mask);
    registry.close();
    rmSync(outdir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
