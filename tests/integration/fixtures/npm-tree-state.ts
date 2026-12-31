/** What npm rows compare of an install: all on disk, whose each command is, npm's record of the tree. */
import type { Outcome } from './npm-beside-rifty.ts';

type Tree = {
  packages?: Record<string, { version?: string; integrity?: string; link?: boolean }>;
};

/** Path → `version integrity`. The other fields of a record are no matter of the tree. */
export const packagesOf = (lock: unknown) =>
  Object.fromEntries(
    Object.entries((lock as Tree | null)?.packages ?? {})
      .filter(([path]) => path !== '')
      .map(([path, { version, integrity }]) => [path, `${version} ${integrity}`]),
  );

export const stateOf = ({ code, own, installed, commands, record }: Outcome) => ({
  code,
  own,
  installed,
  commands,
  record: packagesOf(record),
});

/** The packages npm's record names that are not on disk in that version. */
export function recordMatchesDisk({ own, installed, record }: Outcome): string[] {
  const files = { ...own, ...installed };
  return Object.entries((record as Tree | null)?.packages ?? {}).flatMap(([path, entry]) => {
    if (!path.includes('node_modules/') || entry.link) return [];
    const manifest = files[`${path}/package.json`];
    const version = manifest && (JSON.parse(manifest) as { version?: string }).version;
    return version === entry.version ? [] : [`${path}@${entry.version}: ${version ?? 'absent'}`];
  });
}
