import { type Page, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import * as install from './fixtures/npm-fallback/install.ts';
import {
  type Call,
  FILES,
  ORIGINAL,
  PROJECT_BIN,
  onNode,
} from './fixtures/npm-fallback/scenario.ts';

const registryOrigin = new URL(registryUpstream({})).origin;

async function open(page: Page, image: () => Buffer | undefined, files = FILES) {
  let requests = 0;
  await gotoHarness(page);
  await page.context().route('**/assets/npm.bin', (route) => {
    requests++;
    const body = image();
    return body ? route.fulfill({ body }) : route.fulfill({ status: 503 });
  });
  await bootOwner(page, {
    workspaceId: 'npm-fallback',
    template: 'hidden-empty',
    registryOrigin,
    npmImageUrl: '/assets/npm.bin',
    npmImageMode: 'fallback',
  });
  await page.evaluate(
    async ({ url, files }) => {
      const f = await import(/* @vite-ignore */ url);
      for (const [name, text] of Object.entries(files))
        await f.writeProjectText(`/scratch/${name}`, text);
    },
    { url: sealedWorkbenchFixtureUrl, files },
  );
  const line = (text: string) => execLine(page, text);
  const call = async (words: string): Promise<Call> => {
    const { out } = await line(`node call.cjs ${words}`);
    return JSON.parse(out);
  };
  return { requests: () => requests, line, call };
}

test('a program finds npm: scripts are rifty’s, what it lacks the image’s', async ({ page }) => {
  const node = onNode([PROJECT_BIN, ...ORIGINAL]);
  const image = buildNpmImage();
  const { requests, line, call } = await open(page, () => image);
  try {
    for (const form of ['exec', 'execFile']) {
      expect(await call(`${form} run hello -- a b`)).toMatchObject({ code: 0, stderr: '' });
      expect((await call(`${form} run hello -- a b`)).stdout).toMatch(/\na,b\n$/);
      expect(await call(`${form} run hello --silent -- a b`)).toEqual({
        code: 0,
        stdout: 'a,b\n',
        stderr: '',
      });
      expect((await call(`${form} run fail`)).code).toBe(3);
      const ci = await call(`${form} ci`);
      expect(ci).toMatchObject({ code: 1, stdout: '' });
      expect(ci.stderr).toMatch(/npm\.ci \(.*run npm install/);
      const update = await call(`${form} update`);
      expect(update).toMatchObject({ code: 1, stdout: '' });
      expect(update.stderr).toContain('npm.update (it changes the tree');
    }
    const answers: Call[] = [await call(PROJECT_BIN)];
    for (const form of ['inherit', 'sync']) {
      const { out } = await line(`node call.cjs ${form} run hello -- a b`);
      expect(out, form).toMatch(/\na,b\n(?:code|status) \S*0/);
    }
    expect((await line('npm update')).out).toContain('npm.update (it changes the tree');
    expect((await line('npm ci')).out).toMatch(/npm\.ci \(.*run npm install/);
    // Until a command needs it the prefix is there, without npm.
    expect((await line('ls /usr/local/lib/node_modules')).out).toBe('');
    expect(requests()).toBe(0);

    for (const words of ORIGINAL) answers.push(await call(words));
    expect(answers).toEqual(await node);
    expect(await line('npm pkg get name')).toEqual({ exit: 0, out: '"app"\n' });
    expect(await line('npx --version')).toEqual({ exit: 0, out: '11.21.3\n' });
    // A tool npm started finds it by `npm_execpath` too: the same table.
    const { out } = await line('npx -c "node call.cjs execpath update"');
    expect(out).toContain('npm.update (it changes the tree');
    // npm would link the workspace in and remove what package.json does not name.
    expect((await line('npm init -w packages/a -y')).exit).toBe(0);
    expect((await line('ls node_modules')).out).toMatch(/\btool\b/);
    expect(requests()).toBe(1);
  } finally {
    await closeOwner(page);
  }
});

test('an image that does not come fails only the command that needs it', async ({ page }) => {
  let image: Buffer | undefined;
  const { line, call } = await open(page, () => image);
  try {
    const failed = await call('exec pkg get name');
    expect(failed).toMatchObject({ code: 1, stdout: '' });
    expect(failed.stderr).toMatch(/^npm: .*npm 11\.21\.3 image: .*503/);
    const typed = await line('npm pkg get name');
    expect(typed.exit).toBe(1);
    expect(typed.out).toMatch(/npm 11\.21\.3 image: .*503/);
    expect((await call('exec run hello -- a')).stdout).toMatch(/\na\n$/);
    image = buildNpmImage();
    expect(await call('exec pkg get name')).toEqual({ code: 0, stdout: '"app"\n', stderr: '' });
  } finally {
    await closeOwner(page);
  }
});

test('a program installs, reinstalls and uninstalls as with npm', async ({ page }) => {
  test.setTimeout(180_000);
  const forms = ['exec', 'execFile', 'inherit'];
  const exact = [
    'inner.cjs',
    'pair.cjs',
    'stop.cjs SIGTERM',
    'stop.cjs SIGKILL',
    'deeper.cjs',
    'two.cjs',
  ];
  const node = install.onNode([...forms.map((form) => `make.cjs ${form}`), ...exact]);
  await install.routeRegistry(page);
  const { requests, line } = await open(page, () => undefined, install.FILES);
  try {
    const native = await node;
    for (const [i, form] of forms.entries()) {
      // `npm run` in between: its own program's npm waits for nobody.
      const { out } = await line(form === 'inherit' ? 'npm run make' : `node make.cjs ${form}`);
      expect(install.made(out), form).toEqual(install.made(native[i]!));
    }
    for (const [i, program] of exact.entries()) {
      const { out } = await line(`node ${program}`);
      expect(out, program).toBe(native[forms.length + i]);
    }
    expect(requests()).toBe(0);
  } finally {
    await closeOwner(page);
  }
});

test('an install that runs does not hold the first command of the original npm', async ({
  page,
}) => {
  const node = install.onNode(['beside.cjs']);
  const image = buildNpmImage();
  await install.routeRegistry(page);
  const { line } = await open(page, () => image, install.FILES);
  try {
    expect([(await line('node beside.cjs')).out]).toEqual(await node);
  } finally {
    await closeOwner(page);
  }
});
