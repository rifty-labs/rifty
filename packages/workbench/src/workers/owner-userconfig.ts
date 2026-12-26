import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Vfs } from '@riftydev/vfs';
import { npmUserConfig } from '../glue/npm-config.ts';
import { GUEST_HOME, guestPrivateRoot } from './guest-layout.ts';
import { optionalFile } from './owner-package-inputs.ts';
import type { OwnerVfsAuthority } from './owner-vfs-authority.ts';

const inHome = (root: string, path: string) => `${guestPrivateRoot(root)}/home${path}`;

/** The user's `.npmrc` of an install no shell asked for: the project's public root is unknown here. */
export async function userconfigOf(vfs: Vfs, root: string): Promise<string> {
  const path = await npmUserConfig(vfs, { cwd: root });
  if (path.startsWith(`${GUEST_HOME}/`)) return inHome(root, path.slice(GUEST_HOME.length));
  if (path.startsWith(`${root}/`)) return path;
  throw new NotImplementedError(
    'npm.config.userconfig',
    `${path} for the install of an opened project`,
  );
}

/** Another registry's packages are none of the resolver's: the install will not ask it. */
export const mayHaveOwnRegistry = (files: OwnerVfsAuthority, root: string): boolean =>
  [`${root}/.npmrc`, inHome(root, '/.npmrc')].some((path) =>
    /registry|userconfig/.test(new TextDecoder().decode(optionalFile(files, path) ?? undefined)),
  );

/** The words of a command for the log: no value of a `--//host/:<key>`, no `user:pass@`. */
export const withoutKeys = (words: readonly string[]): string[] =>
  words.map((word) =>
    word.replace(/^(--\/\/[^=]*=).*/s, '$1***').replace(/:\/\/[^/]*@/, '://***@'),
  );
