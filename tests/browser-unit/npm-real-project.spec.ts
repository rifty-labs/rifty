/**
 * An ordinary cloned project in the Workbench terminal (output: live Node 24.16.0 + npm 11.21.3 over the
 * same files, 2026-12-23): bcrypt, a dependency with an install script, TypeScript 7 and a husky-style
 * `prepare`. Packuments are recorded (`fixtures/npm-real-project/record.ts`); tarballs are the
 * committed lock's. Install semantics against real npm:
 * `tests/integration/npm-real-projects.parity.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { type Page, expect, test } from '@playwright/test';
import { routeNpmsOwnLock } from '../registry-locks/npm-lock.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  readOwnerFile,
  writeOwnerFile,
} from './fixtures.ts';
import {
  packageJson,
  printed,
  program,
  routeRecordedPackuments,
} from './fixtures/npm-real-project/project.ts';

async function open(page: Page, workspaceId: string, files: Record<string, string>) {
  await routeRecordedPackuments(page);
  await gotoHarness(page);
  await bootOwner(page, { workspaceId, persistence: 'ephemeral', hiddenEmptyBoot: true });
  for (const [path, text] of Object.entries(files))
    await writeOwnerFile(page, `/scratch/${path}`, text);
}

const run = async (page: Page) => {
  const { exit, out } = await execLine(page, 'node main.js');
  return { exit, out: stripVTControlCharacters(out) };
};

test('a cloned project with bcrypt, an install script, TypeScript 7 and prepare installs and runs', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await open(page, 'npm-real-project', { 'package.json': packageJson, 'main.js': program });
  try {
    // The project asks for husky and does not depend on it: as in npm, packages and lock are there.
    const failed = await execLine(page, 'npm install');
    expect(failed.exit, failed.out).toBe(127);
    expect(failed.out).toContain('npm error command sh -c husky');
    const written = await readOwnerFile(page, '/scratch/package-lock.json');

    const install = await execLine(page, 'npm install --ignore-scripts');
    expect(install.exit, install.out).toBe(0);
    expect(await run(page)).toEqual({ exit: 0, out: printed });
    const lock = await readOwnerFile(page, '/scratch/package-lock.json');
    expect(lock.text).toBe(written.text);
    const { packages } = JSON.parse(lock.text);
    // Beside them TypeScript's native packages, which npm's lock names for every platform.
    const ours = Object.keys(packages).filter((path) => !path.includes('/@typescript/'));
    expect(ours).toEqual([
      '',
      'node_modules/bcrypt',
      'node_modules/bcryptjs',
      'node_modules/core-js',
      'node_modules/node-addon-api',
      'node_modules/node-gyp-build',
      'node_modules/typescript',
    ]);

    // The setting in the project instead of on the command line, over the lock just written.
    await writeOwnerFile(page, '/scratch/.npmrc', 'ignore-scripts=true\n');
    const again = await execLine(page, 'npm install');
    expect(again.exit, again.out).toBe(0);
    expect((await readOwnerFile(page, '/scratch/package-lock.json')).text).toBe(lock.text);
    expect(await run(page)).toEqual({ exit: 0, out: printed });

    const removed = await execLine(page, 'npm uninstall typescript');
    expect(removed.exit, removed.out).toBe(0);
    expect(removed.out).toContain('npm: removed typescript, left 5 package(s)');
    expect((await readOwnerFile(page, '/scratch/package.json')).text).not.toContain('typescript');
    const compiler = '/scratch/node_modules/typescript/package.json';
    expect((await readOwnerFile(page, compiler)).ok).toBe(false);
    expect(await run(page)).toEqual({ exit: 0, out: printed });
  } finally {
    await closeOwner(page);
  }
});

test('npm install bcrypt saves the range npm saves and a CommonJS program loads it', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const manifest = { name: 'app', version: '1.0.0' };
  await open(page, 'npm-install-bcrypt', {
    'package.json': JSON.stringify(manifest),
    'main.js': `const bcrypt = require('bcrypt');\nconsole.log(bcrypt.compareSync('a', bcrypt.hashSync('a', 4)));\n`,
  });
  try {
    const install = await execLine(page, 'npm install bcrypt');
    expect(install.exit, install.out).toBe(0);
    expect(install.out).toContain('bcrypt@6.0.0 internals patched');
    expect(JSON.parse((await readOwnerFile(page, '/scratch/package.json')).text)).toEqual({
      ...manifest,
      dependencies: { bcrypt: '^6.0.0' },
    });
    expect(await run(page)).toEqual({ exit: 0, out: 'true\n' });
  } finally {
    await closeOwner(page);
  }
});

test('bcrypt hashes and compares a Buffer, a digest with bytes UTF-8 has no text for', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await open(page, 'npm-install-bcrypt-buffer', {
    'package.json': JSON.stringify({ name: 'app', version: '1.0.0' }),
    'main.js': `const { createHash } = require('node:crypto');
const bcrypt = require('bcrypt');
const digest = createHash('sha256').update('secret').digest();
const hash = bcrypt.hashSync(digest, '$2b$04$abcdefghijklmnopqrstuu');
bcrypt.hash(digest, hash).then(async (again) => {
  console.log(hash, again === hash, bcrypt.compareSync(digest, hash), await bcrypt.compare('secret', hash));
});
`,
  });
  try {
    const install = await execLine(page, 'npm install bcrypt');
    expect(install.exit, install.out).toBe(0);
    // Node 24.16.0 over npm 11.21.3's install of bcrypt 6.0.0, its native binding (2026-12-30).
    const printed =
      '$2b$04$abcdefghijklmnopqrstuuBcfC43gW7XKykLQ4PIy8EWeFUxWz0GK true true false\n';
    expect(await run(page)).toEqual({ exit: 0, out: printed });
  } finally {
    await closeOwner(page);
  }
});

test('npm ci leaves npm’s own lock as it is, and Vite builds after a page load', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const lock = await routeNpmsOwnLock(page, 'bu-vite-7.3.6-dev');
  const options = {
    workspaceId: `npm-ci-${randomUUID()}`,
    persistence: 'required',
    plan: {
      kind: 'vite',
      id: 'scratch',
      starterId: 'npm-ci',
      templateId: 'browser-unit:npm-ci',
      files: {
        '/package.json': JSON.stringify({ devDependencies: { vite: '7.3.6' } }),
        '/package-lock.json': lock,
        '/index.html': '<!doctype html><script type="module" src="/main.ts"></script>\n',
        '/main.ts': '',
        '/esbuild.cjs': `require('esbuild').transform('let a: 1', { loader: 'ts' }).then(({ code }) => console.log(code));`,
      },
      firstMaterialization: { kind: 'install' },
      port: 5174,
    },
  } as const;
  const readLock = async () => (await readOwnerFile(page, '/scratch/package-lock.json')).text;
  await gotoHarness(page);
  await bootOwner(page, options);
  try {
    const ci = await execLine(page, 'npm ci --ignore-scripts');
    expect(ci.exit, ci.out).toBe(0);
    // An edit: an untouched scratch project opens anew from its starter (ADR-0414).
    const edit = `echo 'const marker: string = "built"; document.title = marker;' > main.ts`;
    expect(await execLine(page, edit)).toEqual({ exit: 0, out: '' });
    expect(await readLock()).toBe(lock);
  } finally {
    await closeOwner(page);
  }
  await gotoHarness(page);
  await bootOwner(page, options);
  try {
    const built = await execLine(page, 'npx vite build');
    expect(built.exit, built.out).toBe(0);
    expect(built.out).toContain('built in');
    expect(await execLine(page, 'node esbuild.cjs')).toEqual({ exit: 0, out: 'let a;\n\n' });
    expect(await readLock()).toBe(lock);
    const { packages } = JSON.parse(lock);
    const installed = await execLine(page, 'npm install --ignore-scripts');
    expect(installed.exit, installed.out).toBe(0);
    expect(JSON.parse(await readLock()).packages).toMatchObject(packages);
  } finally {
    await closeOwner(page);
  }
});
