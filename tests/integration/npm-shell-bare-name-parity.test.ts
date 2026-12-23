/** Which version `npm install` typed in the shell takes, against npm 11.21.3 over one registry. */
import { readFileSync, writeFileSync } from 'node:fs';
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
function registryOf(
  name: string,
  versions: readonly string[],
  latest?: string,
  parentAsks = '*',
): RequestListener {
  return async (request, response) => {
    const url = decodeURIComponent(request.url ?? '');
    const parent = `http://${request.headers.host}/parent.tgz`;
    if (url === '/parent.tgz') return response.end(await makePackageTarball('parent', '1.0.0'));
    if (url === '/parent')
      return response.end(
        JSON.stringify({
          name: 'parent',
          'dist-tags': { latest: '1.0.0' },
          versions: {
            '1.0.0': {
              name: 'parent',
              version: '1.0.0',
              dependencies: { [name]: parentAsks },
              dist: { tarball: parent },
            },
          },
        }),
      );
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

/** `npm install <spec>` over `project` by npm and by rifty: exit code, saved ranges, versions. */
async function compare(registry: RequestListener, spec: string, project: string) {
  type Outcome = { code: number; saved: Record<string, string>; versions: Record<string, string> };
  const outcome = (code: number, pkg: string, lock: string): Outcome => {
    const { '': _, ...packages } = code ? {} : JSON.parse(lock).packages;
    const versions = Object.entries(packages as Record<string, { version: string }>);
    return {
      code,
      saved: JSON.parse(pkg).dependencies ?? {},
      versions: Object.fromEntries(versions.map(([path, entry]) => [path, entry.version])),
    };
  };
  let expected: Outcome | undefined;
  let actual: Outcome | undefined;
  await withRegistry(registry, async (dir, origin, node) => {
    const app = (path: string) => join(dir, 'app', path);
    writeFileSync(app('package.json'), project);
    const code = await node([cli, 'install', spec]).then(
      () => 0,
      (error: { code: number }) => error.code,
    );
    const read = (path: string) => readFileSync(app(path), 'utf8');
    expected = outcome(code, read('package.json'), code ? '' : read('package-lock.json'));

    const vfs = new MemoryVfs();
    await vfs.mkdir('/app', { recursive: true });
    await vfs.writeFile('/app/package.json', project);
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
      const file = (path: string) => vfs.readFileText(`/app/${path}`);
      actual = outcome(
        exitCode,
        await file('package.json'),
        exitCode ? '' : await file('package-lock.json'),
      );
    } finally {
      await shell.dispose();
    }
  });
  return { expected, actual };
}

const STUB = [['1.0.0', '1.1.0!'], '1.1.0'] as const;
const RC = [['1.0.0', '1.1.0-rc.1', '1.1.0-rc.2'], '1.0.0'] as const;
it.each([
  ['pkg', ...STUB, '^1.0.0'],
  ['pkg@', ...STUB, '^1.0.0'],
  ['pkg@latest', ...STUB, '^1.1.0'],
  ['@s/pkg', ...STUB, '^1.0.0'],
  ['@s/pkg@', ...STUB, '^1.0.0'],
  ['pkg@1.1.0-rc.1', ...RC, '^1.1.0-rc.1'],
  ['pkg@^1.1.0-rc.1', ...RC, '^1.1.0-rc.2'],
  ['pkg', ['1.0.0', '2.0.0-rc.1'], '2.0.0-rc.1', '^2.0.0-rc.1'],
  ['pkg', ['1.0.0', '1.1.0'], undefined, '^1.1.0'],
  ['pkg@latest', ['1.0.0', '1.1.0'], undefined, null],
  ['pkg@latest', ['1.0.0', '1.1.0'], '1.2.0', null],
] as const)('npm install %s of %j, latest %s', async (spec, versions, latest, saved) => {
  const name = spec.startsWith('@s/') ? '@s/pkg' : 'pkg';
  const { expected, actual } = await compare(registryOf(name, versions, latest), spec, manifest);
  expect(expected?.saved[name] ?? null).toBe(saved);
  expect(actual).toEqual(expected);
});

// No fresh pick for `*` or `latest`, and npm keeps the one the project already has.
const ONLY_RC = ['1.1.0-rc.1', '1.1.0-rc.2'] as const;
const RC_WITHDRAWN = ['1.1.0-rc.1', '1.1.0-rc.2!'] as const;
it.each([
  ['1.1.0-rc.1', '*', RC_WITHDRAWN, '1.1.0-rc.2'],
  ['latest', '*', RC_WITHDRAWN, '1.1.0-rc.2'],
  ['^1.1.0-rc.1', '*', ONLY_RC, undefined],
  ['1.1.0-rc.1', 'latest', ONLY_RC, undefined],
] as const)(
  'pkg@%s in the project, a dependency asks %s of %j, latest %s',
  async (range, asks, versions, latest) => {
    const project = JSON.stringify({ name: 'app', private: true, dependencies: { pkg: range } });
    const { expected, actual } = await compare(
      registryOf('pkg', versions, latest, asks),
      'parent',
      project,
    );
    expect(Object.keys(expected?.versions ?? {})).toEqual([
      'node_modules/parent',
      'node_modules/pkg',
    ]);
    expect(actual).toEqual(expected);
  },
);
