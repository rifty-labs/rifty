import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { registryUpstream } from '../../../../tools/registry/src/registry-mode.ts';

const dir = 'tests/integration/fixtures/registry/vite-trees';
export const origin = new URL(registryUpstream({})).origin;
export const files = {
  'package.json': '{"name":"vite7","version":"1.0.0","private":true}\n',
  'index.html':
    '<!doctype html><main id="app"></main><script type="module" src="/main.ts"></script>\n',
  'main.ts':
    'const answer: number = 42; document.querySelector("#app")!.textContent = "built " + answer;\n',
};
export function viteRegistry(base: string) {
  const { packages } = JSON.parse(readFileSync(join(dir, 'vite7-npm/package-lock.json'), 'utf8'));
  const source = JSON.parse(readFileSync(join(dir, 'provenance.json'), 'utf8'));
  const bodies = new Map<string, Buffer>();
  for (const key of ['esbuild-wasm@0.28.2', '@rollup/wasm-node@4.70.1']) {
    const item = source[key];
    const name = key.slice(0, key.lastIndexOf('@'));
    packages[`node_modules/${name}`] = {
      version: key.slice(key.lastIndexOf('@') + 1),
      resolved: item.url,
      integrity: item.integrity,
    };
  }
  for (const path of Object.keys(packages)) {
    if (!path) continue;
    const name = path.slice('node_modules/'.length);
    const { version, resolved, integrity, optional, dev, peer, hasInstallScript, ...props } =
      packages[path];
    const tar = new URL(resolved).pathname;
    const item = source[`${name}@${version}`];
    if (item) {
      const body = readFileSync(join(dir, item.archive));
      if (`sha512-${createHash('sha512').update(body).digest('base64')}` !== integrity)
        throw Error(name);
      bodies.set(tar, body);
    }
    const pkg = {
      name,
      version,
      ...props,
      hasInstallScript,
      dist: { tarball: base + tar, integrity },
    };
    bodies.set(
      `/${name}`,
      Buffer.from(
        JSON.stringify({ name, versions: { [version]: pkg }, 'dist-tags': { latest: version } }),
      ),
    );
  }
  return bodies;
}
export async function serveViteRegistry(page: Page) {
  const bodies = viteRegistry(origin);
  const hits: string[] = [];
  await page.context().route('**/npm-registry/**', async (route) => {
    const path = decodeURIComponent(
      new URL(route.request().url()).pathname.slice('/npm-registry'.length),
    );
    hits.push(path);
    const body = bodies.get(path);
    await route.fulfill(
      body
        ? {
            body,
            contentType: path.endsWith('.tgz') ? 'application/octet-stream' : 'application/json',
          }
        : { status: 404 },
    );
  });
  return hits;
}

// Native Node 24.16.0, npm 11.21.3 install vite@7, then npm ci and vite build on Linux.
export function checkViteOutput(
  result: {
    html: string;
    script: string;
    lock: string;
    manifest: string;
    installer: string;
    launcher: string;
    api: string;
  },
  hits: string[],
) {
  const expected = JSON.parse(readFileSync(join(dir, 'vite7-npm/package-lock.json'), 'utf8'));
  expected.packages[''].dependencies.vite = '^7.3.8';
  expect(result.lock).toBe(`${JSON.stringify(expected, null, 2)}\n`);
  expect(JSON.parse(result.manifest).dependencies).toEqual({ vite: '^7.3.8' });
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  expect(sha(result.html)).toBe('25752ed4d6dbb9348b5fde0fed5d9ab5e6a743f30e457ac60786d7bf3d74462b');
  expect(sha(result.script)).toBe(
    'a484b8efd019ddd37cd3c21d5c8e67bf97f2506a1da844e0d3ced24d2c8d40f6',
  );
  const archive = join(dir, '../twin-wrappers/esbuild-0.28.2.tgz');
  for (const [path, text] of [
    ['install.js', result.installer],
    ['lib/main.js', result.api],
    ['bin/esbuild', result.launcher],
  ] as const) {
    expect(text).toBe(
      execFileSync('tar', ['xzOf', archive, `package/${path}`], { encoding: 'utf8' }),
    );
  }
  expect(hits.filter((p) => p.startsWith('/esbuild-wasm/-/'))).toEqual([
    '/esbuild-wasm/-/esbuild-wasm-0.28.2.tgz',
  ]);
  expect(hits.some((p) => p.startsWith('/@esbuild/') && p.endsWith('.tgz'))).toBe(false);
}

export const outputs = {
  html: 'dist/index.html',
  script: 'dist/assets/index-BOHWbVnm.js',
  manifest: 'package.json',
  lock: 'package-lock.json',
  installer: 'node_modules/esbuild/install.js',
  launcher: 'node_modules/esbuild/bin/esbuild',
  api: 'node_modules/esbuild/lib/main.js',
};
