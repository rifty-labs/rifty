/** What `npm ci` refuses, in npm 11.21.3's words: no lock, or one out of sync with package.json. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import type { ArboristNode } from './internal/arborist/arborist-types.ts';
import type { Lockfile } from './linker.ts';

const NO_LOCK = `The \`npm ci\` command can only install with an existing package-lock.json or
npm-shrinkwrap.json with lockfileVersion >= 1. Run an install with npm@5 or
later to generate a package-lock.json file, then try again.`;
const OUT_OF_SYNC =
  '`npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.';

const usageError = (message: string) =>
  Object.assign(new Error(message), { code: 'EUSAGE' as const });

/** `lockfile`: what could be read of the project's. */
export async function assertFrozenLockfile(
  vfs: Vfs,
  cwd: string,
  lockfile: Lockfile | null,
): Promise<void> {
  // TODO(backlog: npm-client/foreign-lockfiles)
  if (await vfs.exists(joinPath(cwd, 'npm-shrinkwrap.json')))
    throw new NotImplementedError(
      'npm-client.npm-shrinkwrap',
      'npm ci installs from it before package-lock.json; rename it to package-lock.json',
    );
  if (lockfile === null) throw usageError(NO_LOCK);
}

/** npm's validate-lockfile.js: every package of the tree to install is in the lock's. */
export function assertInSync(locked: ArboristNode, ideal: ArboristNode): void {
  const errors: string[] = [];
  for (const { location, name, version } of ideal.inventory.values()) {
    const lock = locked.inventory.get(location);
    if (!lock) errors.push(`Missing: ${name}@${version} from lock file`);
    else if (lock.version !== version)
      errors.push(
        `Invalid: lock file's ${lock.name}@${lock.version} does not satisfy ${name}@${version}`,
      );
  }
  if (errors.length > 0) throw usageError(`${OUT_OF_SYNC}\n\n${errors.join('\n')}`);
}
