import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { RIFTY_LOGIN_ENV } from '@riftydev/runtime-js/internal';
import type { Vfs } from '@riftydev/vfs';
import { type NpmSettings, npmSettings, validateSettings } from '../glue/npm-config.ts';
import { GUEST_HOME, guestPrivateRoot } from './guest-layout.ts';
import { optionalFile } from './owner-package-inputs.ts';
import type { OwnerVfsAuthority } from './owner-vfs-authority.ts';

const inHome = (root: string, path: string) => `${guestPrivateRoot(root)}/home${path}`;

/** npm's settings of an install no shell asked for, as a login shell has them: the project's public
 * root is unknown here. */
export async function settingsOfOpened(vfs: Vfs, root: string): Promise<NpmSettings> {
  const config = await npmSettings(vfs, {
    cwd: root,
    env: RIFTY_LOGIN_ENV,
    toOwner(path) {
      if (path.startsWith(`${GUEST_HOME}/`)) return inHome(root, path.slice(GUEST_HOME.length));
      return path.startsWith(`${root}/`) ? path : null;
    },
  });
  const file = String(config.get('userconfig'));
  if (![GUEST_HOME, root].some((at) => file.startsWith(`${at}/`)) || file.includes('${'))
    throw new NotImplementedError(
      'npm.config.userconfig',
      `${file} for the install of an opened project`,
    );
  validateSettings(config);
  return config;
}

/** Another registry's packages are none of the resolver's: the install will not ask it. */
export const mayHaveOwnRegistry = (files: OwnerVfsAuthority, root: string): boolean =>
  [`${root}/.npmrc`, inHome(root, '/.npmrc')].some((path) =>
    /registry|userconfig/.test(new TextDecoder().decode(optionalFile(files, path) ?? undefined)),
  );
