import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import {
  collectLockTarballs,
  prefetchLockTarballs,
  readCached,
} from '../../tools/registry/src/lock-tarballs.ts';
import { registryUpstream, tarballCacheDir } from '../../tools/registry/src/registry-mode.ts';
import { terminalLineRaw } from '../fixtures/terminal-oracle.ts';
import semver from '../integration/fixtures/registry/semver-7.8.4.json' with { type: 'json' };
import { bootOwner, closeOwner, gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';
import { extractNpm } from './fixtures/npm-express/oracle.ts';
import { blockExternalRequests, serve } from './fixtures/npm-express/scenario.ts';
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

// A tarball from the lane cache, verified against its lock (`tests/registry-locks/<scenario>`).
async function laneTarball(
  entries: Map<string, Buffer>,
  scenario: string,
  name: string,
  version: string,
) {
  const upstream = registryUpstream({});
  const locks = collectLockTarballs([`tests/registry-locks/${scenario}`], upstream);
  await prefetchLockTarballs(locks, upstream, tarballCacheDir(process.env));
  const tarball = locks.get(`/${name}/-/${name}-${version}.tgz`);
  if (!tarball) throw Error(`Missing ${name} fixture lock`);
  const bytes = readCached(tarballCacheDir(process.env), tarball);
  if (!bytes) throw Error(`Missing verified ${name} tarball`);
  entries.set(`GET ${tarball.path}`, Buffer.from(bytes));
  return tarball;
}

async function terminalRegistry(entries: Map<string, Buffer>) {
  await laneTarball(entries, 'bu-pnpm', 'pnpm', '11.5.2');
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

type Registry = Awaited<ReturnType<typeof replay>>;

// Node behind pseudo-terminals of the same size, like a user's shell. Node derives the global
// prefix from its executable: contained in `dir`.
function nativeTerminal(
  dir: string,
  registry: Registry,
  app: Record<string, string>,
  env: Record<string, string> = {},
): Run {
  extractNpm(dir);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  copyFileSync(process.execPath, join(bin, 'node'));
  symlinkSync('../package/bin/npm-cli.js', join(bin, 'npm'));
  symlinkSync('/bin/sh', join(bin, 'sh'));
  // A pipe's reader and `env -u`, as the Workbench shell's.
  symlinkSync('/bin/cat', join(bin, 'cat'));
  symlinkSync('/usr/bin/env', join(bin, 'env'));
  const cwd = join(dir, 'app');
  mkdirSync(cwd);
  for (const [name, text] of Object.entries(app)) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    writeFileSync(join(cwd, name), text);
  }
  return async (line) => {
    // The bytes as written: the caller renders them on a screen.
    const result = await terminalLineRaw(line, {
      cwd,
      env: { ...registry.env, ...env, PATH: bin },
      timeout: 60_000,
    });
    expect(result.status, result.stderr + result.stdout).toBe(0);
    return { stdout: result.stdout, stderr: result.stderr };
  };
}

// Workbench's project terminal in original npm mode over the same registry, `app` as its cwd.
// Workbench seeds its own Git repository and root manifest: start with the same unmodified app
// directory and PATH-based commands on both hosts.
async function workbenchTerminal(
  page: Page,
  registry: Registry,
  id: string,
  app: Record<string, string>,
) {
  const image = buildNpmImage();
  await page
    .context()
    .route('**/assets/npm.bin', (route) =>
      route.fulfill({ body: image, contentType: 'application/octet-stream' }),
    );
  const options = {
    workspaceId: id,
    template: 'hidden-empty',
    persistence: 'required',
    namespace: id,
    npmImageUrl: '/assets/npm.bin',
    registryOrigin: registry.origin,
    registryUrl: registry.registryUrl,
  } as const;
  await bootOwner(page, options);
  const open = (initial: boolean) =>
    page.evaluateHandle(
      async ({ url, initial, app }) => {
        const f = await import(/* @vite-ignore */ url);
        if (initial)
          for (const [name, text] of Object.entries(app)) {
            await f.writeProjectText(`/scratch/app/${name}`, text);
          }
        return f.currentProject().terminals.open();
      },
      { url: sealedWorkbenchFixtureUrl, initial, app },
    );
  let terminal: Awaited<ReturnType<typeof open>>;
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
  // The caller's `finally` starts once this returns: setup past the boot closes the owner itself.
  try {
    terminal = await open(true);
    await run('cd app');
  } catch (error) {
    await closeOwner(page);
    throw error;
  }
  return {
    run,
    async reopen() {
      await terminal.dispose();
      await closeOwner(page);
      await bootOwner(page, options);
      terminal = await open(false);
      await run('cd app');
    },
    /** On the success path, before assertions: a throw here never hides a failed one. */
    async dispose() {
      await terminal.dispose();
    },
  };
}

const out = (stdout: string) => ({ stdout: `${stdout}\n█`, stderr: '█' });
/** A screen's text: its ⟦…⟧ style runs dropped (hosts compare them whole). */
const unstyled = (text: string) => text.replace(/ ⟦[^⟧]*⟧/gu, '');
const textOf = (screens: Record<string, { stdout: string; stderr: string }>) =>
  Object.fromEntries(
    Object.entries(screens).map(([key, { stdout, stderr }]) => [
      key,
      { stdout: unstyled(stdout), stderr: unstyled(stderr) },
    ]),
  );
// Node's console colours a number on a colour TTY (`200` yellow); rifty's the same screen.
const NODE_CONSOLE_200 = '200 hello express ⟦0:16777216.3.0.-1.0.0.0.0.0.0.0.0 3:⟧\n█';

test('global pnpm installs Express, runs a project bin and survives a Workbench reopen', async ({
  page,
}) => {
  // ≥2× projected queue time: 156 s local alone × 1.06 CI/local for pnpm-express (PR #917).
  test.setTimeout(360_000);
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-terminal-'));
  const mask = process.umask(0o022);
  const registry = await replay(dir);
  try {
    await terminalRegistry(registry.entries);
    const native = nativeTerminal(dir, registry, files);
    const external = await blockExternalRequests(page);
    await gotoHarness(page);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    const expected = await test.step('Node', () => sequence(page, native, registry.takeRequests));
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
    const { install, add, script, exec, before, npmrc, version, after } = expected;
    expect(textOf({ install, add, script, exec, before, npmrc, version, after })).toMatchObject({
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
    });
    expect(expected.globalRequests).toEqual(['GET /pnpm', 'GET /pnpm/-/pnpm-11.5.2.tgz']);
    expect([before.stdout, after.stdout]).toEqual([NODE_CONSOLE_200, NODE_CONSOLE_200]);
    const workbench = await workbenchTerminal(page, registry, 'pnpm-terminal', files);
    try {
      const actual = await sequence(page, workbench.run, registry.takeRequests, workbench.reopen);
      await workbench.dispose();
      expect(actual).toEqual(expected);
      expect(external).toEqual([]);
    } finally {
      await closeOwner(page);
    }
  } finally {
    process.umask(mask);
    registry.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// A terminal session's environment (ADR-0624): what a line's program reads (TERM, COLORTERM,
// LANG; a piped line too), the colour depth and `util.styleText` it gives (piped, forced, NO_COLOR),
// chalk's colour in pnpm (piped too) and npm's Unicode glyphs, a per-command value winning, the
// session's after a reopen. Root paths read `<root>` on both hosts.
const sessionFiles = {
  'package.json': `${JSON.stringify({ name: 'app', version: '1.0.0', dependencies: { semver: semver.version } })}\n`,
  'quiet.cjs': `require('node:fs').appendFileSync(require('node:path').join(require('node:os').homedir(), '.npmrc'), '\\nupdate-notifier=false\\naudit=false\\nfund=false\\n');`,
  'lib/package.json': `${JSON.stringify({ name: 'lib', version: '1.0.0' })}\n`,
  'lib/index.js': 'module.exports = 1;\n',
  'pn/package.json': `${JSON.stringify({ name: 'pn', private: true, dependencies: { semver: semver.version } })}\n`,
  'pn/pnpm-workspace.yaml': files['pnpm-workspace.yaml'],
};
const SESSION_ENV_LINE = `node -p "[process.env.TERM, process.env.COLORTERM, process.env.LANG].join(' ')"`;
// The session's colour depth (`tty-colors.ts`): strings only, a console number is the console's
// colour (parity `console/colors-*`).
const DEPTH_LINE = `node -e "process.stdout.write([process.stdout.getColorDepth(), process.stderr.hasColors(256), 'getColorDepth' in process.stdin].join(' '))"`;
const STYLE_LINE = `node -e "console.log(require('util').styleText(['bold', 'red'], 'styled'), 'plain')"`;
// `node -p` prints through the global console: an object coloured on the session's terminal.
const PRINT_LINE = `node -p "({ a: 1, s: 'x' })"`;

test('a terminal session gives programs TERM, COLORTERM and LANG as a Node PTY session does', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-session-env-'));
  const mask = process.umask(0o022);
  const registry = await replay(dir);
  const steps = async (run: Run, reopen?: () => Promise<void>) => {
    const root = (await run('pwd')).stdout.trim();
    const shown = async (line: string) => {
      const { stdout, stderr } = await run(line);
      const at = (text: string) => screen(page, text.replaceAll(root, '<root>'));
      return { stdout: await at(stdout), stderr: await at(stderr) };
    };
    await run('node quiet.cjs');
    const env = await shown(SESSION_ENV_LINE);
    const piped = await shown('node -p process.env.TERM | cat');
    const unicode = await shown('npm config get unicode');
    const npmInstall = await shown('npm install');
    const npmRequests = registry.takeRequests();
    const ls = await shown('npm ls');
    const lsC = await shown('LANG=C npm ls');
    const pack = await shown('npm pack ./lib');
    const dumb = await shown('TERM=dumb node -p process.env.TERM');
    const unset = await shown('env -u TERM node -p "String(process.env.TERM)"');
    const printed = await shown(PRINT_LINE);
    const depth = await shown(DEPTH_LINE);
    const depthDumb = await shown(`TERM=dumb ${DEPTH_LINE}`);
    const style = await shown(STYLE_LINE);
    const stylePiped = await shown(`${STYLE_LINE} | cat`);
    const styleForced = await shown(`FORCE_COLOR=1 ${STYLE_LINE} | cat`);
    const styleNoColor = await shown(`NO_COLOR=1 ${STYLE_LINE}`);
    await run('npm install -g pnpm@11.5.2');
    registry.takeRequests();
    const pnpmInstall = await shown('pnpm -C pn install');
    const pnpmRequests = registry.takeRequests();
    const list = await shown('pnpm -C pn list');
    const listDumb = await shown('TERM=dumb pnpm -C pn list');
    const listPiped = await shown('pnpm -C pn list | cat');
    expect(registry.takeRequests()).toEqual([]);
    await reopen?.();
    const reopened = await shown(SESSION_ENV_LINE);
    return {
      ...{ env, piped, unicode, npmInstall, ls, lsC, pack, dumb, unset, printed },
      ...{ depth, depthDumb, style, stylePiped, styleForced, styleNoColor },
      ...{ pnpmInstall, list, listDumb, listPiped, reopened, npmRequests, pnpmRequests },
    };
  };
  try {
    await terminalRegistry(registry.entries);
    const native = nativeTerminal(dir, registry, sessionFiles);
    const external = await blockExternalRequests(page);
    await gotoHarness(page);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    const expected = await test.step('Node', () => steps(native));
    const styled = / ⟦[^⟧]+⟧/u;
    expect(expected).toMatchObject({
      env: out('xterm-256color truecolor en_US.UTF-8'),
      piped: out('xterm-256color'),
      unicode: out('true'),
      ls: out('app@1.0.0 <root>\n└── semver@7.8.4\n'),
      lsC: out('app@1.0.0 <root>\n`-- semver@7.8.4\n'),
      dumb: out('dumb'),
      unset: out('undefined'),
      depth: { stdout: '24 true false█', stderr: '█' },
      depthDumb: { stdout: '1 false false█', stderr: '█' },
      stylePiped: out('styled plain'),
      styleNoColor: out('styled plain'),
      reopened: out('xterm-256color truecolor en_US.UTF-8'),
    });
    expect(expected.pack.stderr).toContain('📦  lib@1.0.0');
    expect(expected.printed.stdout).toMatch(styled);
    expect(expected.pnpmInstall.stdout).toMatch(styled);
    expect(expected.list.stdout).toMatch(styled);
    expect(expected.listDumb.stdout).not.toMatch(styled);
    expect(expected.listPiped.stdout).not.toMatch(styled);
    expect(unstyled(expected.listPiped.stdout)).toBe(unstyled(expected.list.stdout));
    expect(expected.style.stdout).toMatch(/^styled plain ⟦0:\S+ 6:⟧\n█$/u);
    expect(expected.styleForced).toEqual(expected.style);
    const workbench = await workbenchTerminal(page, registry, 'pnpm-session-env', sessionFiles);
    try {
      const actual = await test.step('Workbench', () => steps(workbench.run, workbench.reopen));
      await workbench.dispose();
      expect(actual).toEqual(expected);
      expect(external).toEqual([]);
    } finally {
      await closeOwner(page);
    }
  } finally {
    process.umask(mask);
    registry.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// pnpm's latest-11 beside the pinned 11.5.2 above: 11.25.0+ links `createPrivateKey`, `KeyObject`,
// `sign`, `verify` from `node:crypto` at load (ADR-0623). The project has no `packageManager` pin.
test('pnpm latest-11 (11.29.1) starts and installs Express in Workbench', async ({ page }) => {
  test.setTimeout(360_000);
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-latest-11-'));
  const home = `/dev/shm/rifty-pnpm-latest-11-${randomUUID()}`;
  const mask = process.umask(0o022);
  const registry = await replay(dir);
  const app = {
    'package.json': `${JSON.stringify({ name: 'app', private: true })}\n`,
    'pnpm-workspace.yaml': files['pnpm-workspace.yaml'],
    'quiet.cjs': files['quiet.cjs'],
  };
  const steps = async (run: Run) => {
    // 11.29.1 names its store, under each host's HOME: `~` on both, so the line wraps alike.
    const home = (await run(`node -p "require('os').homedir()"`)).stdout.trim();
    const shown = async (line: string) => {
      const { stdout, stderr } = await run(line);
      const at = (text: string) => screen(page, text.replaceAll(home, '~'));
      return { stdout: await at(stdout), stderr: await at(stderr) };
    };
    await run('node quiet.cjs');
    const install = await shown('npm install -g pnpm@11.29.1');
    const globalRequests = registry.takeRequests();
    const version = await shown('pnpm --version');
    const add = await shown('pnpm add express');
    const requests = registry.takeRequests();
    const read = await shown(`node -e "console.log(require('express/package.json').version)"`);
    expect(registry.takeRequests()).toEqual([]);
    return { install, globalRequests, version, add, requests, read };
  };
  try {
    await laneTarball(registry.entries, 'bu-pnpm-latest-11', 'pnpm', '11.29.1');
    mkdirSync(home);
    // The store on another device, as rifty's: its project is the root of its own mount (pnpm keeps
    // the store in HOME); native needs the explicit dir to stay on `/dev/shm` (backlog/runtime-js/fs-hard-links).
    const store = join(home, '.local/share/pnpm/store');
    const native = nativeTerminal(dir, registry, app, { HOME: home, pnpm_config_store_dir: store });
    const external = await blockExternalRequests(page);
    await gotoHarness(page);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    const expected = await test.step('Node', () => steps(native));
    expect(expected).toMatchObject({
      install: out('\nadded 1 package in <time>'),
      globalRequests: ['GET /pnpm', 'GET /pnpm/-/pnpm-11.29.1.tgz'],
      version: out('11.29.1'),
      read: out('5.3.0'),
    });
    expect(expected.add.stdout).toContain('+ express 5.3.0');
    expect(expected.add.stdout).toContain('Done in <time> using pnpm v11.29.1');
    expect(expected.add.stdout).toContain('Packages are copied from the content-addressable store');
    const workbench = await workbenchTerminal(page, registry, 'pnpm-latest-11', app);
    try {
      const actual = await test.step('Workbench', () => steps(workbench.run));
      await workbench.dispose();
      expect(actual).toEqual(expected);
      expect(external).toEqual([]);
    } finally {
      await closeOwner(page);
    }
  } finally {
    process.umask(mask);
    registry.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

// Excalidraw's lock pins esbuild 0.19.10: its postinstall ended the install by `Unsupported platform`.
test('pnpm installs esbuild 0.19.10 and 0.18.20, and both compile as in Node', async ({ page }) => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-esbuild-'));
  const registry = await replay(dir);
  try {
    const { entries } = registry;
    await laneTarball(entries, 'bu-pnpm', 'pnpm', '11.5.2');
    const versions: Record<string, object> = {};
    for (const version of ['0.19.10', '0.18.20']) {
      const wrapper = `esbuild-${version}.tgz`;
      entries.set(
        `GET /esbuild/-/${wrapper}`,
        readFileSync(`tests/integration/fixtures/registry/twin-wrappers/${wrapper}`),
      );
      const twin = await laneTarball(entries, 'bu-pnpm-esbuild', 'esbuild-wasm', version);
      const dist = { tarball: `${registry.origin}${twin.path}`, integrity: twin.integrity };
      versions[version] = { name: 'esbuild-wasm', version, dist };
    }
    entries.set(
      'GET /esbuild-wasm',
      Buffer.from(JSON.stringify({ name: 'esbuild-wasm', versions })),
    );
    const app: Record<string, string> = {};
    const fixtures = new URL('./fixtures/pnpm-esbuild/', import.meta.url);
    for (const name of readdirSync(fixtures))
      app[name] = readFileSync(new URL(name, fixtures), 'utf8');
    await gotoHarness(page);
    const workbench = await workbenchTerminal(page, registry, 'pnpm-esbuild', app);
    try {
      await workbench.run('npm install -g pnpm@11.5.2');
      await workbench.run('pnpm install --frozen-lockfile');
      const { stdout } = await workbench.run('node use.cjs');
      // Node 24.16.0 with the native releases.
      const code = 'var n=(e=>(e[e.x=1]="x",e))(n||{});export const a=1;\n';
      const bundle =
        '(() => {\n  // b.ts\n  var b = 2;\n\n  // <stdin>\n  console.log(b);\n})();\n';
      expect(stdout.trim().split(/\r?\n/)).toEqual(
        ['0.19.10', '0.18.20'].map((version) => JSON.stringify([version, code, bundle])),
      );
      await workbench.dispose();
    } finally {
      await closeOwner(page);
    }
  } finally {
    registry.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
