/** `npm install pkg` typed in the shell, against npm 11.21.3 over one registry. */
import { readFileSync } from 'node:fs';
import type { RequestListener } from 'node:http';
import { join } from 'node:path';
import { RegistryClient } from '@riftydev/npm-client';
import { Shell } from '@riftydev/shell';
import { MemoryVfs } from '@riftydev/vfs';
import { expect, it } from 'vitest';
import { makePackageTarball } from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { createTestNpmPackageAcquisitionAuthority } from '../../packages/workbench/src/glue/npm-shell-command.test-fixture.ts';
import { createNpmShellCommand } from '../../packages/workbench/src/glue/npm-shell-command.ts';
import { cli, manifest, withRegistry } from '../browser-unit/fixtures/npm-express/oracle.ts';

/** `!` marks a deprecated version. */
function registryOf(name: string, versions: readonly string[], latest?: string): RequestListener {
  return async (request, response) => {
    const url = decodeURIComponent(request.url ?? '');
    const tarball = /pkg-(.+)\.tgz$/.exec(url)?.[1];
    if (tarball) return response.end(await makePackageTarball(name, tarball));
    if (url !== `/${name}`) return response.writeHead(404).end('{}');
    const entries = versions.map((entry) => {
      const version = entry.replace('!', '');
      const dist = { tarball: `http://${request.headers.host}/pkg-${version}.tgz` };
      const deprecated = entry.endsWith('!') ? { deprecated: 'a stub' } : {};
      return [version, { name, version, ...deprecated, dist }];
    });
    const tags = latest === undefined ? {} : { latest };
    const versionMap = Object.fromEntries(entries);
    response.end(JSON.stringify({ name, 'dist-tags': tags, versions: versionMap }));
  };
}

const STUB = [['1.0.0', '1.1.0!'], '1.1.0'] as const;
it.each([
  ['pkg', ...STUB, '^1.0.0'],
  ['pkg@', ...STUB, '^1.0.0'],
  ['pkg@latest', ...STUB, '^1.1.0'],
  ['@s/pkg', ...STUB, '^1.0.0'],
  ['@s/pkg@', ...STUB, '^1.0.0'],
  ['pkg', ['1.0.0', '2.0.0-rc.1'], '2.0.0-rc.1', '^2.0.0-rc.1'],
  ['pkg', ['1.0.0', '1.1.0'], undefined, '^1.1.0'],
  ['pkg@latest', ['1.0.0', '1.1.0'], undefined, null],
  ['pkg@latest', ['1.0.0', '1.1.0'], '1.2.0', null],
] as const)('npm install %s of %j, latest %s', async (spec, versions, latest, saved) => {
  const name = spec.startsWith('@s/') ? '@s/pkg' : 'pkg';
  await withRegistry(registryOf(name, versions, latest), async (dir, origin, node) => {
    const outcome = (code: number, read: (path: string) => string) => ({
      code,
      saved: JSON.parse(read('package.json')).dependencies?.[name] ?? null,
      version:
        code === 0
          ? JSON.parse(read('package-lock.json')).packages[`node_modules/${name}`].version
          : null,
    });
    const code = await node([cli, 'install', spec]).then(
      () => 0,
      (error: { code: number }) => error.code,
    );
    const expected = outcome(code, (path) => readFileSync(join(dir, 'app', path), 'utf8'));
    expect(expected.saved).toBe(saved);

    const vfs = new MemoryVfs();
    await vfs.mkdir('/app', { recursive: true });
    await vfs.writeFile('/app/package.json', manifest);
    const deps = { vfs, registry: new RegistryClient({ baseUrl: origin }) };
    const shell = new Shell({ cwd: '/app' });
    shell.registerCommand(
      'npm',
      createNpmShellCommand({
        ...deps,
        packageAcquisitionAuthority: createTestNpmPackageAcquisitionAuthority(deps),
      }),
    );
    try {
      const { exitCode } = await shell.run(`npm install ${spec}`);
      const files: Record<string, string> = {
        'package.json': await vfs.readFileText('/app/package.json'),
        'package-lock.json': exitCode ? '' : await vfs.readFileText('/app/package-lock.json'),
      };
      expect(outcome(exitCode, (path) => files[path]!)).toEqual(expected);
    } finally {
      await shell.dispose();
    }
  });
});
