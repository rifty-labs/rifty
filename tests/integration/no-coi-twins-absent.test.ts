import { execFileSync } from 'node:child_process';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { invocationTwins } from '../../packages/workbench/src/workers/no-coi-twin-rules.ts';
import { createTwinPreparation, twinsAbsent } from '../no-coi/fixtures/no-coi-twins-absent.ts';

const registry = new URL('./fixtures/registry/', import.meta.url).pathname;
const refusal = (trigger: string) =>
  `Not implemented: twin-catalogue.${trigger} (twin preparation is not in this sandbox: add the 'native-twins' capability)`;

function unpack(archive: string, root: string, paths: readonly string[]) {
  return Object.fromEntries(
    paths.map((path) => [
      `${root}/${path}`,
      execFileSync('tar', ['xzOf', `${registry}${archive}`, `package/${path}`]).toString(),
    ]),
  );
}
const esbuild = unpack('twin-wrappers/esbuild-0.28.2.tgz', '/p/node_modules/esbuild', [
  'package.json',
  'install.js',
  'bin/esbuild',
  'lib/main.js',
]);
const rollup = unpack('rollup-companions/packages/rollup-4.63.1.tgz', '/p/node_modules/rollup', [
  'package.json',
  'dist/native.js',
]);
const SHIM =
  "// rifty: rollup native bindings shim — real WASM parser (shadow registry, install-time)\nconst native = require('@rollup/wasm-node/dist/native.js');\n\nexports.parse = native.parse;\nexports.parseAsync = native.parseAsync;\nexports.xxhashBase64Url = native.xxhashBase64Url;\nexports.xxhashBase36 = native.xxhashBase36;\nexports.xxhashBase16 = native.xxhashBase16;\n";

/** What resolving `path` throws with this hook, or `null`. */
function thrown(
  files: Record<string, string>,
  path: string,
  hook: Parameters<typeof createModuleLoader>[1]['twinSubstitution'],
) {
  const fs = new MemoryFsSync();
  fs.loadFixture(files);
  const loader = createModuleLoader(fs, { cwd: '/p', twinSubstitution: hook });
  try {
    loader.resolver.resolve(path, { fromFile: '/p/index.js', esm: false });
    return null;
  } catch (error) {
    return error as Error;
  }
}

const CASES = [
  ['esbuild 0.28.2 launcher', esbuild, '/p/node_modules/esbuild/bin/esbuild', 'esbuild@0.28.2'],
  ['esbuild 0.28.2 API', esbuild, '/p/node_modules/esbuild/lib/main.js', 'esbuild@0.28.2'],
  [
    'rollup 4.63.1 native binding',
    rollup,
    '/p/node_modules/rollup/dist/native.js',
    'rollup@4.63.1',
  ],
  [
    'an edited esbuild API',
    { ...esbuild, '/p/node_modules/esbuild/lib/main.js': 'module.exports = "local";\n' },
    '/p/node_modules/esbuild/lib/main.js',
    null,
  ],
  [
    "rifty's rollup shim",
    { ...rollup, '/p/node_modules/rollup/dist/native.js': SHIM },
    '/p/node_modules/rollup/dist/native.js',
    null,
  ],
] as const;

it.each(CASES)(
  '%s: refused by name exactly where a launch without a prepared twin names one',
  async (_, files, path, trigger) => {
    const absent = thrown(files, path, twinsAbsent);
    const unprepared = thrown(files, path, await invocationTwins({ catalogue: [], results: [] }));
    if (trigger === null) {
      expect(absent).toBeNull();
      expect(unprepared).toBeNull();
      return;
    }
    expect(absent).toMatchObject({ name: 'NotImplementedError', message: refusal(trigger) });
    expect(unprepared).toMatchObject({
      name: 'NotImplementedError',
      message: expect.stringContaining(`twin-catalogue.${trigger}.missing-twin`),
    });
  },
);

it("the owner's absence: every launch gets the hook, cancel settles, a child's twin.prepare is refused by name", async () => {
  const twins = createTwinPreparation();
  expect(await twins.launch('/p', '/p/index.js')).toBe(twinsAbsent);
  await expect(twins.cancel()).resolves.toBeUndefined();
  await expect(
    twins.child({ cwd: '/p', entry: 'index.js', name: 'rollup', version: '4.63.1' }, undefined),
  ).rejects.toMatchObject({ name: 'NotImplementedError', message: refusal('rollup@4.63.1') });
  await expect(twins.child(7, undefined)).rejects.toThrow('invalid twin preparation request');
});
