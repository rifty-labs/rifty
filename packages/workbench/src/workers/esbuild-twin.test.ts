import { execFileSync } from 'node:child_process';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { createTwinPreparation } from './no-coi-install-context.ts';
import { invocationTwins } from './no-coi-invocation-scope.ts';

const packageRoot = '/project/node_modules/esbuild';
const bin = `${packageRoot}/bin/esbuild`;
const archive = (version: string) =>
  new URL(
    `../../../../tests/integration/fixtures/registry/${version === '0.28.0' ? 'rollup-companions/packages/' : 'twin-wrappers/'}esbuild-${version}.tgz`,
    import.meta.url,
  ).pathname;
function fixture(version: string) {
  const fs = new MemoryFsSync();
  for (const path of ['package.json', 'install.js', 'bin/esbuild', 'lib/main.js']) {
    const bytes = execFileSync('tar', ['xzOf', archive(version), `package/${path}`]);
    fs.loadFixture({ [`${packageRoot}/${path}`]: bytes.toString() });
  }
  return fs;
}

it.each(['0.28.0', '0.28.2'])(
  'the esbuild@%s launcher asks for the exact twin before npm writes a lock',
  async (version) => {
    const fs = fixture(version);
    const prepare = createTwinPreparation(
      fs,
      fs,
      async () => undefined,
      () => undefined,
    );
    const ready = await prepare(packageRoot, bin, { name: 'esbuild', version, resume: false });
    const loader = createModuleLoader(fs, {
      cwd: packageRoot,
      twinSubstitution: invocationTwins(ready),
    });
    expect(() => loader.resolver.resolve(bin, { fromFile: '/', esm: false })).toThrow(
      `esbuild@${version}.delivery (esbuild-wasm@${version}: Error: no connected HTTP registry`,
    );
  },
);
