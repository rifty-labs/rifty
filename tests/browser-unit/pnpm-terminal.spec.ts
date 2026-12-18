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
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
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
  // Settings past the first keep output independent of timing on both hosts:
  // pnpm never awaits its update check (main's checkForUpdates) and warns on
  // slow requests and tarballs (as in pnpm-express.spec.ts, which covers the notice).
  'pnpm-workspace.yaml': [
    'preferSymlinkedExecutables: true',
    'updateNotifier: false',
    'fetchMinSpeedKiBps: 0',
    'fetchWarnTimeoutMs: 3600000',
    '',
  ].join('\n'),
  // npm never awaits its update check either (cli/entry.js).
  'quiet.cjs': `require('node:fs').appendFileSync(require('node:path').join(require('node:os').homedir(), '.npmrc'), '\\nupdate-notifier=false\\n');`,
  'npmrc.cjs': `console.log(JSON.stringify(require('node:fs').readFileSync(require('node:path').join(require('node:os').homedir(), '.npmrc'), 'utf8')));`,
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

type Output = { stdout: string; stderr: string };
type Run = (line: string) => Promise<Output>;

// Compare what the user sees: rifty's terminal widget renders each stream at
// 80×24, the size Workbench runs commands at. Spinners, progress redraws and
// line clears settle there. Read from xterm's state cell by cell: █ where the
// cursor ends (▯ if hidden), ▒ for a concealed character, ⟦column:style⟧ where
// colors or emphasis change, a closing row if the alternate screen is left on.
// Elapsed time is the one normalized value.
async function screen(page: Page, output: string) {
  const rows = await page.evaluate(
    async ({ url, output }) => {
      const { RiftyTerminal } = await import(/* @vite-ignore */ url);
      const terminal = new RiftyTerminal({ onInput: () => {} });
      try {
        terminal.write(output);
        await terminal.snapshotBufferSettled(); // write barrier
        const xterm = terminal.term; // no public cell reader or cursor visibility
        const hidden = xterm._core.coreService.isCursorHidden;
        if (typeof hidden !== 'boolean') throw new Error('xterm cursor visibility not found');
        const cursor = hidden ? '▯' : '█';
        const buffer = xterm.buffer.active;
        const y = buffer.baseY + buffer.cursorY;
        const cell = buffer.getNullCell();
        const rows: { text: string; styles: string }[] = [];
        for (let i = 0; i < buffer.length; i++) {
          const line = buffer.getLine(i);
          let text = '';
          let styles = '';
          let style = '';
          for (let x = 0; x < line.length; x++) {
            if (i === y && x === buffer.cursorX) text += cursor;
            line.getCell(x, cell);
            const chars = cell.getChars();
            if (cell.getWidth() === 0 && chars === '') continue; // wide char's second cell
            text += chars === '' ? ' ' : cell.isInvisible() && chars.trim() ? '▒' : chars;
            const next = cell.isAttributeDefault()
              ? ''
              : [
                  cell.getFgColorMode(),
                  cell.getFgColor(),
                  cell.getBgColorMode(),
                  cell.getBgColor(),
                  cell.isBold(),
                  cell.isDim(),
                  cell.isItalic(),
                  cell.isUnderline(),
                  cell.isBlink(),
                  cell.isInverse(),
                  cell.isStrikethrough(),
                  cell.isOverline(),
                ]
                  .map(Number)
                  .join('.');
            if (next !== style) styles += ` ${x}:${next}`;
            style = next;
          }
          if (i === y && buffer.cursorX >= line.length) text += cursor;
          rows.push({ text, styles: styles.trim() });
        }
        if (buffer.type !== 'normal') rows.push({ text: '(alternate screen)', styles: '' });
        return rows;
      } finally {
        terminal.dispose();
      }
    },
    { url: terminalUrl, output },
  );
  const lines = rows.map(({ text, styles }) => text.trimEnd() + (styles ? ` ⟦${styles}⟧` : ''));
  while (lines.at(-1) === '') lines.pop();
  return lines.join('\n').replace(/ in (?:\d+m )?\d+(?:\.\d+)?(?:ms|s|m)\b/g, ' in <time>');
}

async function sequence(
  page: Page,
  run: Run,
  takeRequests: () => string[],
  reopen?: () => Promise<void>,
) {
  const shown = async (line: string) => {
    const { stdout, stderr } = await run(line);
    return { stdout: await screen(page, stdout), stderr: await screen(page, stderr) };
  };
  await run('node quiet.cjs');
  const install = await shown('npm install -g pnpm@11.5.2');
  const globalRequests = takeRequests();
  const add = await shown('pnpm add express');
  const requests = takeRequests();
  const script = await shown('pnpm run probe');
  const exec = await shown('pnpm exec semver 1.2.3');
  const before = await shown('node serve.cjs');
  await reopen?.();
  const npmrc = await shown('node npmrc.cjs'); // HOME kept across reopen
  const version = await shown('pnpm --version');
  const after = await shown('node serve.cjs');
  const prefix = (await run('npm prefix -g')).stdout.trim();
  const inspect = await run(`node inspect.cjs tree '${prefix.replaceAll("'", "'\\''")}'`);
  expect(inspect.stderr).toBe('');
  const { tree, lock, global } = JSON.parse(inspect.stdout);
  expect(takeRequests()).toEqual([]);
  const screens = { install, add, script, exec, before, npmrc, version, after };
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
    // Node behind pseudo-terminals of the same size, like a user's shell.
    const pty = fileURLToPath(new URL('./fixtures/pnpm-express/pty.py', import.meta.url));
    const expected = await test.step('Node', () =>
      sequence(
        page,
        async (line) => {
          const { stdout } = await promisify(execFile)('/usr/bin/python3', ['-I', pty, line], {
            cwd,
            env: { ...registry.env, PATH: bin },
            timeout: 60_000,
            maxBuffer: 8 * 1024 * 1024,
          });
          const result = JSON.parse(stdout);
          expect(result.code, result.stderr + result.stdout).toBe(0);
          return { stdout: result.stdout, stderr: result.stderr };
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
    const out = (stdout: string) => ({ stdout: `${stdout}\n█`, stderr: '█' });
    expect(expected).toMatchObject({
      install: out('\nadded 1 package in <time>'),
      add: out(
        [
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
      ),
      script: {
        stdout: '11.5.2\nhello from node\n1.2.3\n█',
        stderr: '$ pnpm --version && node hello.cjs && semver 1.2.3\n█',
      },
      exec: out('1.2.3'),
      before: out('200 hello express'),
      npmrc: out(JSON.stringify('\nupdate-notifier=false\n')),
      version: out('11.5.2'),
      after: out('200 hello express'),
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
      const actual = await sequence(page, run, registry.takeRequests, async () => {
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
