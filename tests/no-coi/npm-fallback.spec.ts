import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  type Call,
  FILES,
  ORIGINAL,
  PROJECT_BIN,
  onNode,
} from '../browser-unit/fixtures/npm-fallback/scenario.ts';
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
  image: (request: number) => Buffer | undefined | Promise<Buffer>,
): Promise<{ results: (Result & { readonly fetched: number })[]; requests: number }> {
  let requests = 0;
  await page.goto('/no-coi-harness.html');
  await page.context().route('**/npm.bin', async (route) => {
    const body = await image(++requests);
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
      files: FILES,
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
    'node call.cjs execFile install ms',
    'node call.cjs inherit run hello -- a b',
    'npm run hello -- a b',
    'npm update',
    'node call.cjs execFile run hello --silent -- a b',
    'node call.cjs exec ci',
    'npm ci',
    `node call.cjs ${PROJECT_BIN}`,
  ];
  const original = [
    ...ORIGINAL.map((line) => `node call.cjs ${line}`),
    'npm pkg get name',
    'npx --version',
    'npx -c "node call.cjs execpath install ms"',
    'npm init -w packages/a -y',
    'ls node_modules',
  ];
  const { results } = await runLines(page, [...own, ...original], () => image);
  const [
    exec,
    execFile,
    fail,
    update,
    install,
    inherit,
    typed,
    refused,
    silent,
    ci,
    typedCi,
    projectBin,
  ] = results;
  for (const ran of [exec!, execFile!].map(said)) {
    expect(ran).toMatchObject({ code: 0, stderr: '' });
    expect(ran.stdout).toMatch(/\na,b\n$/);
  }
  expect(said(fail!).code).toBe(3);
  expect(said(update!)).toMatchObject({ code: 1, stdout: '' });
  expect(said(update!).stderr).toContain('npm.update (it changes the tree');
  expect(said(install!).stderr).toContain('npm.install.from-program');
  expect(inherit!.stdout).toMatch(/\na,b\ncode 0\n$/);
  expect(typed!.stdout).toMatch(/\na,b\n$/);
  expect(refused!.status).not.toBe('completed');
  expect(refused!.stderr + (refused!.error?.message ?? '')).toContain('npm.update (it changes');
  expect(said(silent!)).toEqual({ code: 0, stdout: 'a,b\n', stderr: '' });
  expect(said(ci!)).toMatchObject({ code: 1, stdout: '' });
  for (const text of [said(ci!).stderr, typedCi!.stderr + (typedCi!.error?.message ?? '')])
    expect(text).toMatch(/npm\.ci \(.*run npm install/);
  // The first line of `original` is the first that fetches, for every program after it too. A typed
  // npm runs in the sandbox's Worker, which is then replaced (ADR-0581): the next one fetches again.
  expect(results[own.length]!.fetched).toBe(0);
  expect(results[own.length + ORIGINAL.length]!.fetched).toBe(1);

  const answers = results.slice(own.length);
  expect([projectBin!, ...answers.slice(0, ORIGINAL.length)].map(said)).toEqual(await node);
  const [pkg, npx, execpath, init, tree] = answers.slice(ORIGINAL.length);
  expect(pkg).toMatchObject({ exitCode: 0, stdout: '"app"\n', stderr: '' });
  expect(npx).toMatchObject({ exitCode: 0, stdout: '11.21.3\n', stderr: '' });
  expect(execpath!.stdout).toContain('npm.install.from-program');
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
  const image = buildNpmImage();
  const { results, requests } = await runLines(
    page,
    ['node call.cjs exec pkg get name'],
    // sync-fs-bridge.ts answers 504 at 30 s.
    () => new Promise((resolve) => setTimeout(() => resolve(image), 32_000)),
  );
  expect(said(results[0]!)).toEqual({ code: 0, stdout: '"app"\n', stderr: '' });
  expect(requests).toBe(1);
});
