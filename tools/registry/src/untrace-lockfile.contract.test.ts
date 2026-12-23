/** Both places a lock keeps a recipe's entries in: `packages`, and `rifty.packages` (ADR-0639). */
import { expect, it } from 'vitest';
import { lockTree, untraceLockfile } from '../../shadow-registry/tools/untrace-lockfile.ts';

const at = 'node_modules/esbuild';
const npms = { version: '0.28.0', resolved: 'https://r.test/esbuild.tgz', integrity: 'sha512-a' };
const facade = { version: '0.28.0', bin: { esbuild: 'bin/esbuild' }, riftyShadowRecipe: 'recipe' };
const twin = { version: '0.28.0', resolved: 'https://r.test/wasm.tgz', integrity: 'sha512-b' };
const shadowSubstitutions = {
  applied: [
    {
      trigger: { name: 'esbuild', version: '0.28.0' },
      acquisition: { kind: 'registry', name: 'esbuild-wasm' },
      materialization: { installPath: at },
    },
  ],
};
const head = { lockfileVersion: 3 };
const inPackages = {
  ...head,
  packages: { [at]: facade, 'node_modules/esbuild-wasm': twin },
  rifty: { shadowSubstitutions },
};
const inRifty = {
  ...head,
  packages: { [at]: npms },
  rifty: { shadowSubstitutions, packages: inPackages.packages },
};
const dist = async () => ({ resolved: npms.resolved, integrity: npms.integrity });

it('untraces either form to the plain lock', async () => {
  const old = await untraceLockfile(inPackages, dist);
  expect(old.lockfile).toEqual({ ...head, packages: { [at]: { ...npms, bin: facade.bin } } });
  expect(old.triggers).toHaveLength(1);
  const { lockfile, triggers } = await untraceLockfile(inRifty, () => {
    throw new Error("npm's record is in the lock");
  });
  expect(lockfile).toEqual({ ...head, packages: { [at]: npms } });
  expect(triggers).toEqual([]);
});

it('untraces a lock rifty wrote from scratch and then changed: the mark in one place, the twin in the other', async () => {
  const { [at]: marked, ...twins } = inPackages.packages as Record<string, object>;
  const mixed = {
    ...head,
    packages: { [at]: marked as Record<string, unknown> },
    rifty: { shadowSubstitutions, packages: twins as Record<string, Record<string, unknown>> },
  };
  const { lockfile } = await untraceLockfile(mixed, dist);
  expect(lockfile).toEqual({ ...head, packages: { [at]: { ...npms, bin: facade.bin } } });
});

it('compares the installed tree, wherever the entries are', () => {
  expect(lockTree(JSON.stringify(inRifty))).toBe(lockTree(JSON.stringify(inPackages)));
  const packages = { ...inPackages.packages, 'node_modules/esbuild-wasm': npms };
  const moved = { ...inRifty, rifty: { shadowSubstitutions, packages } };
  expect(lockTree(JSON.stringify(moved))).not.toBe(lockTree(JSON.stringify(inPackages)));
});
