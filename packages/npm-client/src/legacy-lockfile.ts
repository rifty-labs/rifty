import { type NpmHost, createNpm } from './ideal-tree.ts';
import type { Lockfile } from './linker.ts';

const SECTIONS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
] as const;

/** The same lock as version 2: npm's own code makes the `dependencies` older npms read. */
export async function asVersion2(
  /** The lock may be ahead of `manifest`. */
  {
    vfs,
    cwd,
    manifest,
    options,
  }: Pick<NpmHost, 'vfs' | 'cwd'> & {
    readonly manifest: string;
    readonly options: NpmHost['options'] | undefined;
  },
  lockfile: Lockfile,
): Promise<object> {
  const root = lockfile.packages[''];
  const project = {
    ...(manifest && JSON.parse(manifest)),
    ...Object.fromEntries(SECTIONS.map((section) => [section, root?.[section]])),
  };
  const npm = createNpm({
    ...{ vfs, cwd, manifest: JSON.stringify(project), registry: '' },
    ...(options && { options }),
    canStay: () => true,
    packument: () => Promise.reject(new Error('a lock is read alone')),
  });
  const { meta } = await npm.lockedTree(npm.lockText(lockfile));
  meta.lockfileVersion = 2;
  const { dependencies } = meta.commit() as { readonly dependencies?: object };
  return {
    ...lockfile,
    lockfileVersion: 2,
    ...(dependencies && JSON.parse(npm.lockText({ dependencies }))),
  };
}
