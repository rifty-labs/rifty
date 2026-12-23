import { MemoryVfs, type Vfs } from '@riftydev/vfs';
import { expect, it } from 'vitest';
import * as npmClientRoot from './index.ts';
import * as linker from './linker.ts';
const root = 'node_modules';
const nested = `${root}/host/node_modules`;
const entrypoints = ['public', 'cancellable', 'prepared'] as const;
type Entrypoint = (typeof entrypoints)[number];
type Package = linker.ResolvedPackage;

function pkg(name: string, scope: string, target: string, fileTarget = target): Package {
  // biome-ignore format: fixture fields are one value, not separate behavior.
  return { name, version: '1.0.0', installPath: `${scope}/${name}`, dependencies: {}, bin: { shared: target }, files: { [fileTarget]: new Uint8Array() } };
}

// biome-ignore format: compact table builders keep the scenario matrix vertical.
const packages = (scope: string, ...owners: string[]): Package[] => owners.map((owner) => pkg(owner, scope, `bin/${owner}.js`));

async function project() {
  const vfs = new MemoryVfs();
  await vfs.mkdir('/project', { recursive: true });
  return { vfs };
}

async function linkThrough(
  entrypoint: Entrypoint,
  vfs: Vfs,
  packages: readonly Package[],
): Promise<void> {
  if (entrypoint === 'public') return npmClientRoot.link(vfs, '/project', packages);
  if (entrypoint === 'cancellable') {
    return linker.linkInstallTree(vfs, '/project', packages, () => {});
  }
  const prepared = linker.preflightPackageInstallPaths(packages);
  return linker.linkPreparedInstallTree(vfs, '/project', prepared, () => {});
}

it.each([
  ['root', root],
  ['nested', nested],
] as const)(
  '[fault: frozen-assumption][fault: observable-order] links the first of two %s claimants, in npm order',
  async (_label, scope) => {
    for (const entrypoint of entrypoints) {
      for (const owners of [
        ['a-cli', 'z-cli'],
        ['z-cli', 'a-cli'],
      ]) {
        const { vfs } = await project();
        await linkThrough(entrypoint, vfs, packages(scope, ...owners));
        expect(await vfs.readFileText(`/project/${scope}/.bin/shared`)).toBe(
          "#!/usr/bin/env node\nimport('../a-cli/bin/a-cli.js');\n",
        );
      }
    }
  },
);

it('[fault: sibling-drift] links independent scopes', async () => {
  const independent = [...packages(root, 'root-cli'), ...packages(nested, 'nested-cli')];
  const rootedTargets = [
    pkg('rooted-root', root, '../rooted.js', 'rooted.js'),
    pkg('rooted-nested', nested, '/absolute.js', 'absolute.js'),
  ];
  // biome-ignore format: one compact row per green ingress case.
  const cases = [
    ['public', independent, [['/project/node_modules/.bin/shared', '../root-cli/bin/root-cli.js'], ['/project/node_modules/host/node_modules/.bin/shared', '../nested-cli/bin/nested-cli.js']]],
    ['cancellable', independent, [['/project/node_modules/.bin/shared', '../root-cli/bin/root-cli.js'], ['/project/node_modules/host/node_modules/.bin/shared', '../nested-cli/bin/nested-cli.js']]],
    ['prepared', independent, [['/project/node_modules/.bin/shared', '../root-cli/bin/root-cli.js'], ['/project/node_modules/host/node_modules/.bin/shared', '../nested-cli/bin/nested-cli.js']]],
    ['public', rootedTargets, [['/project/node_modules/.bin/shared', '../rooted-root/rooted.js'], ['/project/node_modules/host/node_modules/.bin/shared', '../rooted-nested/absolute.js']]],
    ['cancellable', rootedTargets, [['/project/node_modules/.bin/shared', '../rooted-root/rooted.js'], ['/project/node_modules/host/node_modules/.bin/shared', '../rooted-nested/absolute.js']]],
    ['prepared', rootedTargets, [['/project/node_modules/.bin/shared', '../rooted-root/rooted.js'], ['/project/node_modules/host/node_modules/.bin/shared', '../rooted-nested/absolute.js']]],
  ] as const;
  for (const [entrypoint, packages, launchers] of cases) {
    const observed = await project();
    await linkThrough(entrypoint, observed.vfs, packages);
    for (const [path, target] of launchers) {
      expect(await observed.vfs.readFileText(path)).toBe(
        `#!/usr/bin/env node\nimport('${target}');\n`,
      );
    }
  }
});
