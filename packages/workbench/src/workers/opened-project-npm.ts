/** The install of an opened project: the `npm install` of a login shell in its root. */
import { RIFTY_LOGIN_ENV } from '@riftydev/runtime-js/internal';
import type { CommandContext } from '@riftydev/shell';
import type { FsSync, Vfs } from '@riftydev/vfs';
import type { NpmContext } from '../glue/npm-config.ts';
import { npmLog } from '../glue/npm-log.ts';
import { checkSettings, readNpm } from '../glue/npm-scripts.ts';
import { createGuestLayout } from './guest-layout.ts';
import { createProjectTerminalNamespace } from './project-terminal-namespace.ts';

export async function openedProjectNpm(
  project: {
    readonly vfs: Vfs;
    readonly fsSync: FsSync;
    readonly root: string;
    readonly publicRoot: string;
    readonly hasNpmImage: boolean;
  },
  stdout: CommandContext['stdout'],
): Promise<NpmContext> {
  const { vfs, fsSync, root, publicRoot, hasNpmImage } = project;
  const namespace = createProjectTerminalNamespace({
    layout: createGuestLayout(publicRoot, root, hasNpmImage),
    fileSystem: fsSync,
  });
  const { toGuestPath, toOwnerContext: mapInvocationContext } = namespace;
  const shell = { cwd: publicRoot, env: { ...RIFTY_LOGIN_ENV }, stdout, stderr: stdout };
  const { ctx } = await readNpm({ vfs, toGuestPath, mapInvocationContext }, ['install'], shell);
  checkSettings(ctx, npmLog(ctx));
  return ctx;
}
