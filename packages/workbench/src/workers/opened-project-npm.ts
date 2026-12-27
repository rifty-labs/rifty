/** The install of an opened project: the `npm install` of a login shell in its root. */
import { RIFTY_LOGIN_ENV, RIFTY_TERMINAL_ENV } from '@riftydev/runtime-js/internal';
import type { FsSync, Vfs } from '@riftydev/vfs';
import type { NpmContext } from '../glue/npm-config.ts';
import { untypedInstall } from '../glue/npm-scripts.ts';
import { createGuestLayout } from './guest-layout.ts';
import { createProjectTerminalNamespace } from './project-terminal-namespace.ts';

/** What a terminal of the project starts with. */
export const TERMINAL_LOGIN: Readonly<Record<string, string>> = {
  ...RIFTY_LOGIN_ENV,
  ...RIFTY_TERMINAL_ENV,
};

export async function openedProjectNpm(
  project: {
    readonly vfs: Vfs;
    readonly fsSync: FsSync;
    readonly root: string;
    readonly publicRoot: string;
    readonly hasNpmImage: boolean;
  },
  say: (text: string | Uint8Array) => void,
): Promise<NpmContext> {
  const { vfs, fsSync, root, publicRoot, hasNpmImage } = project;
  const namespace = createProjectTerminalNamespace({
    layout: createGuestLayout(publicRoot, root, hasNpmImage),
    fileSystem: fsSync,
  });
  const { toGuestPath, toOwnerContext: mapInvocationContext } = namespace;
  const deps = { vfs, toGuestPath, mapInvocationContext };
  return await untypedInstall(deps, publicRoot, TERMINAL_LOGIN, say);
}
