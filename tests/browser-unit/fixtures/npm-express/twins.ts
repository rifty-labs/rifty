import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Adjacent registry releases, including the bundled napi-wasm in Lightning CSS.
export async function archives(origin: string) {
  const registry = 'tests/integration/fixtures/registry';
  const packages = `${registry}/rollup-companions/packages`;
  const bodies = new Map<string, Buffer>();
  const manifests = new Map<string, Record<string, unknown>>();
  for (const file of [
    ...['4.63.1', '4.63.2'].flatMap((v) => [
      `${packages}/rollup-${v}`,
      `${packages}/rollup-wasm-node-${v}`,
    ]),
    ...['1.32.0', '1.33.0'].flatMap((v) => [
      `${registry}/twin-wrappers/lightningcss-${v}`,
      `tools/shadow-registry/src/fixtures/lightningcss-wasm-${v}`,
    ]),
    `${packages}/types-estree-1.0.9`,
    `${registry}/vite-trees/detect-libc-2.1.2`,
  ]) {
    const bytes = readFileSync(`${file}.tgz`);
    const pkg = JSON.parse(
      execFileSync(
        'tar',
        [
          'xOf',
          `${file}.tgz`,
          file.endsWith('estree-1.0.9') ? 'estree/package.json' : 'package/package.json',
        ],
        { encoding: 'utf8' },
      ),
    );
    const { name, version } = pkg;
    const path = `/${name}/-/${name.split('/').pop()}-${version}.tgz`;
    const versions = manifests.get(name) ?? {};
    versions[version] = {
      ...pkg,
      dist: {
        tarball: origin + path,
        integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
      },
    };
    manifests.set(name, versions);
    bodies.set(path, bytes);
  }
  for (const [name, versions] of manifests)
    bodies.set(
      `/${name}`,
      Buffer.from(
        JSON.stringify({ name, versions, 'dist-tags': { latest: Object.keys(versions).at(-1) } }),
      ),
    );
  return bodies;
}

// A real native wrapper is enough to reach a cold fetch, without running npm in each fault row.
export function rollupFiles() {
  const archive =
    'tests/integration/fixtures/registry/rollup-companions/packages/rollup-4.63.1.tgz';
  return Object.fromEntries(
    ['dist/native.js', 'package.json'].map((path) => [
      `node_modules/rollup/${path}`,
      execFileSync('tar', ['xOf', archive, `package/${path}`], { encoding: 'utf8' }),
    ]),
  );
}
