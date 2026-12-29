import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import * as globals from '../browser-unit/fixtures/npm-fallback/global.ts';
import * as install from '../browser-unit/fixtures/npm-fallback/install.ts';
import {
  type Call,
  FILES,
  ORIGINAL,
  PROJECT_BIN,
  onNode,
} from '../browser-unit/fixtures/npm-fallback/scenario.ts';
import * as scripts from '../browser-unit/fixtures/npm-fallback/scripts.ts';
import { type Page, expect, test } from './fixtures/test.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
});

interface Result {
  readonly status: string;
  readonly exitCode?: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: { readonly message: string };
}

/** Each line on its own, in one project; `fetched`: image requests before it. */
async function runLines(
  page: Page,
  lines: readonly string[],
  image: (request: number) => Buffer | 'slow' | undefined,
  files: Readonly<Record<string, string>> = FILES,
): Promise<{ results: (Result & { readonly fetched: number })[]; requests: number }> {
  let requests = 0;
  await page.goto('/no-coi-harness.html');
  await page.context().route('**/npm.bin', async (route) => {
    const body = image(++requests);
    if (body === 'slow')
      return route.continue({ url: new URL('/__no-coi-slow-npm-image', page.url()).href });
    return body ? route.fulfill({ body }) : route.fulfill({ status: 503 });
  });
  await page.exposeFunction('imageRequests', () => requests);
  const results = await page.evaluate(
    async ({ root, origin, files, lines }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const s = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { namespace: 'npm-fallback', persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          npmImageUrl: '/npm.bin',
          npmImageMode: 'fallback',
          registryUrl: '/npm-registry',
          registryOrigin: origin,
        },
      });
      try {
        const p = s.project({ root: '/app' });
        for (const [name, text] of Object.entries(files)) await p.fs.writeFile(name, text);
        const results = [];
        for (const line of lines) {
          const fetched = await (
            window as unknown as { imageRequests(): Promise<number> }
          ).imageRequests();
          const { status, exitCode, stdout, stderr, error } = await p.run(line).completion;
          results.push({
            fetched,
            status,
            exitCode,
            stdout,
            stderr,
            ...(error ? { error: { message: String(error.message) } } : {}),
          });
        }
        return results;
      } finally {
        s.dispose();
      }
    },
    {
      root: process.cwd(),
      origin: new URL(registryUpstream({})).origin,
      files,
      lines: [...lines],
    },
  );
  return { results, requests };
}

const said = (result: Result): Call => {
  expect(result, JSON.stringify(result)).toMatchObject({ status: 'exited', exitCode: 0 });
  return JSON.parse(result.stdout);
};

test('a program finds npm: scripts are rifty’s, what it lacks the image’s', async ({ page }) => {
  const node = onNode([PROJECT_BIN, ...ORIGINAL]);
  const image = buildNpmImage();
  const own = [
    'node call.cjs exec run hello -- a b',
    'node call.cjs execFile run hello -- a b',
    'node call.cjs execFile run fail',
    'node call.cjs exec update',
    'node call.cjs inherit run hello -- a b',
    'npm run hello -- a b',
    'npm update',
    'node call.cjs execFile run hello --silent -- a b',
    `node call.cjs ${PROJECT_BIN}`,
  ];
  const original = [
    ...ORIGINAL.map((line) => `node call.cjs ${line}`),
    'npm pkg get name',
    'npx --version',
    'npx -c "node call.cjs execpath update"',
    'npm init -w packages/a -y',
    'ls node_modules',
  ];
  const { results } = await runLines(page, [...own, ...original], () => image);
  const [exec, execFile, fail, update, inherit, typed, refused, silent, projectBin] = results;
  for (const ran of [exec!, execFile!].map(said)) {
    expect(ran).toMatchObject({ code: 0, stderr: '' });
    expect(ran.stdout).toMatch(/\na,b\n$/);
  }
  expect(said(fail!).code).toBe(3);
  expect(said(update!)).toMatchObject({ code: 1, stdout: '' });
  expect(said(update!).stderr).toContain('npm.update (it changes the tree');
  expect(inherit!.stdout).toMatch(/\na,b\ncode 0\n$/);
  expect(typed!.stdout).toMatch(/\na,b\n$/);
  expect(refused!.status).not.toBe('completed');
  expect(refused!.stderr + (refused!.error?.message ?? '')).toContain('npm.update (it changes');
  expect(said(silent!)).toEqual({ code: 0, stdout: 'a,b\n', stderr: '' });
  // The first line of `original` is the first that fetches, for every program after it too. A typed
  // npm runs in the sandbox's Worker, which is then replaced (ADR-0581): the next one fetches again.
  expect(results[own.length]!.fetched).toBe(0);
  expect(results[own.length + ORIGINAL.length]!.fetched).toBe(1);

  const answers = results.slice(own.length);
  expect([projectBin!, ...answers.slice(0, ORIGINAL.length)].map(said)).toEqual(await node);
  const [pkg, npx, execpath, init, tree] = answers.slice(ORIGINAL.length);
  expect(pkg).toMatchObject({ exitCode: 0, stdout: '"app"\n', stderr: '' });
  expect(npx).toMatchObject({ exitCode: 0, stdout: '11.21.3\n', stderr: '' });
  expect(execpath!.stdout).toContain('npm.update (it changes the tree');
  // npm would link the workspace in and remove what package.json does not name.
  expect(init).toMatchObject({ exitCode: 0 });
  expect(tree!.stdout).toMatch(/\btool\b/);
});

test('an image that does not come fails only the command that needs it', async ({ page }) => {
  const image = buildNpmImage();
  const { results, requests } = await runLines(
    page,
    [
      'node call.cjs exec pkg get name',
      'npm pkg get name',
      'node call.cjs exec run hello -- a',
      'node call.cjs exec pkg get name',
    ],
    (request) => (request > 2 ? image : undefined),
  );
  const [child, typed, script, retried] = results;
  expect(said(child!)).toMatchObject({ code: 1, stdout: '' });
  expect(said(child!).stderr).toMatch(/^npm: .*npm 11\.21\.3 image: .*503/);
  expect(typed!.exitCode).not.toBe(0);
  expect(typed!.stderr + (typed!.error?.message ?? '')).toMatch(/npm 11\.21\.3 image: .*503/);
  expect(said(script!).stdout).toMatch(/\na\n$/);
  expect(said(retried!)).toEqual({ code: 0, stdout: '"app"\n', stderr: '' });
  expect(requests).toBe(3);
});

test('a download longer than one Service Worker call is waited for', async ({ page }) => {
  const { results, requests } = await runLines(
    page,
    ['node call.cjs exec pkg get name'],
    () => 'slow',
  );
  expect(said(results[0]!)).toEqual({ code: 0, stdout: '"app"\n', stderr: '' });
  expect(requests).toBe(1);
});

test('a global install is npm’s own: its command runs by name, the project stays as it was', async ({
  page,
}) => {
  const node = globals.onNode();
  await install.routeRegistry(page, scripts.answer);
  const image = buildNpmImage();
  const lines = [
    'node global.cjs',
    'npm install -g greets',
    'greet typed',
    'ls',
    'npm uninstall --global greets',
  ];
  const { results } = await runLines(page, lines, () => image, globals.FILES);
  const [program, installed, typed, files, removed] = results;
  expect(program, JSON.stringify(program)).toMatchObject({ status: 'exited', exitCode: 0 });
  expect(JSON.parse(program!.stdout)).toEqual(await node);
  expect(installed, JSON.stringify(installed)).toMatchObject({ exitCode: 0 });
  expect(typed).toMatchObject({ exitCode: 0, stdout: 'hello typed 0\n' });
  expect(files!.stdout).not.toMatch(/node_modules|package-lock/);
  expect(removed).toMatchObject({ exitCode: 0 });
});

test('a program installs, reinstalls and uninstalls as with npm', async ({ page }) => {
  test.setTimeout(180_000);
  const lines = [
    'node make.cjs exec',
    'node make.cjs execFile',
    'npm run make',
    'node inner.cjs',
    'node pair.cjs',
    'node stop.cjs SIGTERM',
    'node stop.cjs SIGKILL',
    'node deeper.cjs',
    'node two.cjs',
  ];
  const node = install.onNode(
    lines.map((line) => (line === 'npm run make' ? 'make.cjs inherit' : line.slice(5))),
  );
  await install.routeRegistry(page);
  const { results, requests } = await runLines(page, lines, () => undefined, install.FILES);
  const native = await node;
  for (const [i, line] of lines.entries()) {
    const { stdout, stderr, error } = results[i]!;
    const what = `${line}: ${stderr}${error?.message ?? ''}`;
    if (line.includes('make')) expect(install.made(stdout), what).toEqual(install.made(native[i]!));
    else expect(stdout, what).toBe(native[i]);
  }
  expect(requests).toBe(0);
});

for (const names of [
  ['order', 'patches', 'edits', 'nests', 'tool'],
  ['bad', 'first', 'own', 'own-killed', 'setting', 'sets', 'policy'],
  ['optional'],
] as const)
  test(`install scripts run as with npm: ${names.join(', ')}`, async ({ page }) => {
    test.setTimeout(240_000);
    const node = scripts.onNode(names);
    await install.routeRegistry(page, scripts.answer);
    const { results } = await runLines(
      page,
      names.map((name) => `node case.cjs run ${name}`),
      () => undefined,
      scripts.FILES,
    );
    const native = await node;
    for (const [i, name] of names.entries())
      expect(scripts.stateIn(results[i]!.stdout + results[i]!.stderr), name).toEqual(native[i]);
  });

test('install scripts of a typed npm run as those of a program’s', async ({ page }) => {
  test.setTimeout(240_000);
  const names = ['order', 'bad'] as const;
  const node = scripts.onNode(names);
  await install.routeRegistry(page, scripts.answer);
  const { results } = await runLines(
    page,
    names.flatMap((name) => [
      `node case.cjs make ${name}`,
      ...scripts
        .linesOf(name)
        .flatMap((words) => [`cd ${name} && npm ${words}`, `node case.cjs state ${name}`]),
    ]),
    () => undefined,
    scripts.FILES,
  );
  let at = 0;
  for (const [i] of names.entries()) {
    at++;
    for (const native of (await node)[i]!) {
      const [typed, state] = [results[at++]!, results[at++]!];
      scripts.expectTyped(
        {
          exit: typed.exitCode,
          out: typed.stdout + typed.stderr,
          state: scripts.stateIn(state.stdout),
        },
        native,
        '/app',
      );
    }
  }
});

test('an install whose script changes package.json is as npm’s, and says the next boot re-installs', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const node = scripts.onNode(['edits']);
  await install.routeRegistry(page, scripts.answer);
  const { results } = await runLines(
    page,
    ['node case.cjs make edits', 'cd edits && npm install edits', 'node case.cjs state edits'],
    () => undefined,
    scripts.FILES,
  );
  const [, typed, state] = results;
  const native = (await node)[0]![0]!;
  expect(native.line).toBe('install edits');
  scripts.expectTyped(
    {
      exit: typed!.exitCode,
      out: typed!.stdout + typed!.stderr,
      state: scripts.stateIn(state!.stdout),
    },
    native,
    '/app',
  );
  // rifty's own (the no-COI core, its install part's module): the tree is not stamped as of a
  // package.json that changed under it.
  expect(typed!.stderr).toContain(
    'npm: WARNING: package.json changed during the install — install stamp skipped; the next boot re-installs\n',
  );
});

test('Stop ends the install of a program, and package.json is as before it', async ({ page }) => {
  await install.routeRegistry(page);
  await page.goto('/no-coi-harness.html');
  const got = await page.evaluate(
    async ({ root, origin }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const s = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { namespace: 'npm-stop', persistence: 'required' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
          registryOrigin: origin,
        },
      });
      try {
        const p = s.project({ root: '/app' });
        await p.fs.writeFile('package.json', '{"name":"stopped"}');
        await p.fs.writeFile(
          'run.cjs',
          "require('child_process').spawn('npm', ['install', 'never-answered'], { stdio: 'inherit' })",
        );
        const run = p.run('node run.cjs');
        await new Promise<void>((resolve) =>
          run.onOutput(({ chunk }: { chunk: string }) => {
            if (chunk.includes('installing')) resolve();
          }),
        );
        const { status, worker } = await run.stop();
        const manifest = await p.fs.readFile('package.json', 'utf8');
        const { exitCode } = await p.run('npm install ms').completion;
        return { status, worker, manifest, next: exitCode };
      } finally {
        s.dispose();
      }
    },
    { root: process.cwd(), origin: new URL(registryUpstream({})).origin },
  );
  expect(got).toEqual({
    status: 'cancelled',
    worker: 'retained',
    manifest: '{"name":"stopped"}',
    next: 0,
  });
});
