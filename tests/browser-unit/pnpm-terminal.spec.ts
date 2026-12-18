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
import { expect, test } from '@playwright/test';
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
import {
  blockExternalRequests,
  duration,
  notice,
  npmRecordings,
  serve,
} from './fixtures/npm-express/scenario.ts';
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
  entries.set('GET /npm', npmRecordings().get('GET /npm')!);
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

// npm draws a spinner on a terminal and never awaits its update check.
function npmStderr(stderr: string) {
  return stripVTControlCharacters(stderr).replace(/^[\\|/\-\u2800-\u28ff]+/u, '');
}

const done = 'Progress: resolved 66, reused 0, downloaded 66, added 66, done\n';
// The package count, then everything from the final progress line on. Progress
// redraws stay out, and so does pnpm's concurrent update notice, which can even
// follow Done.
function summary(stdout: string) {
  // A redraw's cursor moves would join digits to the line, so split at each escape.
  const packages = stdout
    .split('\x1b')
    .map((part) => part.replace(/^\[[\d;]*[A-Za-z]/, ''))
    .join('\n')
    .match(/^Packages: \+\d+$/m)?.[0];
  const tail = stdout
    .slice(stdout.lastIndexOf(done))
    .replace(/\n {3}╭─+╮\n(?: {3}│[^\n]*│\n)+ {3}╰─+╯\n\n/, '')
    .replace(/^Done in (?:\d+m )?\d+(?:\.\d+)?(?:ms|s|m) using /m, 'Done in <time> using ');
  return `${packages}\n${tail}`;
}

type Output = { stdout: string; stderr: string };
async function sequence(
  run: (line: string) => Promise<Output>,
  takeRequests: () => string[],
  reopen?: () => Promise<void>,
) {
  const install = await run('npm install -g pnpm@11.5.2');
  // invariant: npm's cli/entry.js never awaits its update check. parity: tests/browser-unit/npm-express.spec.ts
  expect(['', notice]).toContain(npmStderr(install.stderr));
  const installed = duration(install.stdout);
  const globalRequests = takeRequests();
  const add = await run('pnpm add express');
  expect(add.stderr).toBe('');
  expect(add.stdout).toContain(done);
  const added = summary(add.stdout);
  const requests = takeRequests();
  const script = await run('pnpm run probe');
  const exec = await run('pnpm exec semver 1.2.3');
  const before = await run('node serve.cjs');
  await reopen?.();
  const version = await run('pnpm --version');
  const after = await run('node serve.cjs');
  const prefix = await run('npm prefix -g');
  const inspect = await run(`node inspect.cjs tree ${prefix.stdout.trim()}`);
  expect(inspect.stderr).toBe('');
  const { tree, lock, global } = JSON.parse(inspect.stdout);
  expect(takeRequests()).toEqual([]);
  const commands = { installed, added, script, exec, before, version, after };
  return { ...commands, globalRequests, requests, tree, lock, global };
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
    const expected = await test.step('Node', () =>
      sequence(async (line) => {
        const [cmd, ...args] = line.split(' ');
        return promisify(execFile)(join(bin, cmd!), args, {
          cwd,
          env: { ...registry.env, PATH: bin },
          timeout: 60_000,
          maxBuffer: 2 * 1024 * 1024,
        });
      }, registry.takeRequests));
    expect(expected.tree).toContainEqual([
      'node_modules/.bin/semver',
      0o777,
      'link',
      '../.pnpm/semver@7.8.4/node_modules/semver/bin/semver.js',
    ]);
    expect(expected.installed).toBe('\nadded 1 package in <time>\n');
    expect(expected.added).toBe(
      `Packages: +66\n${done}\ndependencies:\n+ express 5.3.0\n+ semver 7.8.4\n\nDone in <time> using pnpm v11.5.2\n`,
    );
    expect(expected.global).toContainEqual([
      'bin/pnpm',
      0o777,
      'link',
      '../lib/node_modules/pnpm/bin/pnpm.mjs',
    ]);
    expect(expected.before).toEqual({ stdout: '200 hello express\n', stderr: '' });
    expect(expected.after).toEqual(expected.before);
    expect(expected.version).toEqual({ stdout: '11.5.2\n', stderr: '' });
    expect(expected.script.stdout).toBe('11.5.2\nhello from node\n1.2.3\n');
    expect(expected.exec.stdout).toBe('1.2.3\n');
    const external = await blockExternalRequests(page);
    await gotoHarness(page);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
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
      const run = async (line: string) => {
        const result = await terminal.evaluate(async (t, line) => {
          const output = { stdout: '', stderr: '' };
          const detach = t.attach((s: string, stream: 'stdout' | 'stderr') => {
            output[stream] += s;
          });
          try {
            const command = t.run(line);
            const exit = await command.exited;
            await command.close();
            return { ...output, code: exit.code };
          } finally {
            detach();
          }
        }, line);
        expect(result.code, result.stderr + result.stdout).toBe(0);
        return { stdout: result.stdout, stderr: result.stderr };
      };
      await run('cd app');
      const actual = await sequence(run, registry.takeRequests, async () => {
        await terminal.dispose();
        await closeOwner(page);
        await bootOwner(page, options);
        terminal = await open(false);
        await run('cd app');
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
