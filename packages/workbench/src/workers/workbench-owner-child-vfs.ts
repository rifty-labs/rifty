import type { SyncRpcDispatcher } from '@riftydev/kernel';
import type { Fetcher } from '@riftydev/npm-client';
import { type TwinDelivery, loadTwinDelivery } from '@riftydev/npm-client/internal';
import type { VfsMutationGuard, VfsMutationIntent } from '@riftydev/vfs';
import { VfsError, dirname, normalizePath } from '@riftydev/vfs/internal';
import { reportHasFailure } from '../glue/install-stamp.ts';
import { twinRegistry } from '../glue/registry-fetch.ts';
import type { NormalizedWorkbenchPackageAcquisition } from '../workbench/internal/workbench-package-acquisition.ts';
import { TWIN_PREFIX, contains, guestPrivateRoot } from './guest-layout.ts';
import type { OwnerVfsAuthority } from './owner-vfs-authority.ts';
import type { WorkbenchProjectVfs } from './workbench-project-vfs.ts';

const twinPrefix = (root: string) => normalizePath(`${dirname(root)}/${TWIN_PREFIX}`);

/**
 * The project-publication intent for one child intent, or `null` when it writes
 * only the active project's private guest area (ADR-0531 §5: persisted by the
 * owner authority, never published as project files).
 */
function projectIntent(privateRoot: string, intent: VfsMutationIntent): VfsMutationIntent | null {
  const cache = twinPrefix(privateRoot);
  const check = (raw: string, destructive: boolean) => {
    const path = normalizePath(raw);
    if (path.startsWith(cache) || (destructive && contains(path, cache)))
      throw new VfsError('EROFS', '/.rifty/twins');
  };
  if ('path' in intent) {
    check(
      intent.path,
      intent.kind === 'rm' || intent.kind === 'replace' || intent.kind === 'replace-contents',
    );
    return contains(privateRoot, intent.path) ? null : intent;
  }
  check(intent.targetPath, true);
  if (intent.kind === 'rename') check(intent.sourcePath, true);
  if (contains(privateRoot, intent.targetPath)) return null;
  return intent.kind === 'copy' && contains(privateRoot, intent.sourcePath)
    ? { kind: 'write', path: intent.targetPath }
    : intent;
}

interface ActiveChildVfsProject {
  readonly root: string;
  readonly vfs: Pick<WorkbenchProjectVfs, 'mutationGuard'>;
}

/** One child-write gate: package transition, apply, project publication, reply. */
export function createWorkbenchOwnerChildVfsMutationGuard(options: {
  readonly activeProject: () => ActiveChildVfsProject | null;
}): VfsMutationGuard {
  return (intents, apply) => {
    const admitted = options.activeProject();
    if (admitted === null) {
      throw new Error('ClosedHandleError: no active Workbench project owns child VFS writes');
    }
    const projectIntents = intents
      .map((intent) => projectIntent(guestPrivateRoot(admitted.root), intent))
      .filter((intent): intent is VfsMutationIntent => intent !== null);
    return (async () => {
      let result: Awaited<ReturnType<typeof apply>>;
      try {
        result =
          projectIntents.length === 0
            ? await apply()
            : await admitted.vfs.mutationGuard(projectIntents, apply);
      } catch (error) {
        const current = options.activeProject();
        if (current?.root !== admitted.root || current.vfs !== admitted.vfs) {
          throw new AggregateError(
            [
              error,
              new Error('ClosedHandleError: Workbench project changed during child VFS write'),
            ],
            'Workbench child VFS mutation and project identity check failed',
          );
        }
        throw error;
      }
      const current = options.activeProject();
      if (current?.root !== admitted.root || current.vfs !== admitted.vfs) {
        throw new Error('ClosedHandleError: Workbench project changed during child VFS write');
      }
      return result;
    })();
  };
}

// Private writes have no project publication. The dispatcher admits requests only
// while this project is open, including when the next project reuses its path.
export function installProjectTwins(
  dispatcher: SyncRpcDispatcher,
  projectRoot: string,
  authority: OwnerVfsAuthority,
  acquisition: NormalizedWorkbenchPackageAcquisition,
  fetcher?: Fetcher,
) {
  let delivery: Promise<TwinDelivery> | undefined;
  dispatcher.register('twin.ensure', async (request) => {
    if (acquisition.mode !== 'registry' || !acquisition.registryOrigin)
      throw Error("no connected HTTP registry: set registryOrigin, or run rifty's npm install");
    const { registryOrigin, registryUrl } = acquisition;
    delivery ??= loadTwinDelivery().then(({ createTwinDelivery }) =>
      createTwinDelivery({
        fs: authority,
        cachePrefix: twinPrefix(projectRoot),
        flush: async (dir) => {
          const report = await authority.flush();
          return !report || !reportHasFailure(report, (path) => contains(dir, path));
        },
        registry: twinRegistry(registryOrigin, registryUrl, fetcher),
        registryKey: JSON.stringify([registryOrigin, registryUrl]),
      }),
    );
    return (await delivery).ensure(request);
  });
  return async () => {
    dispatcher.unregister('twin.ensure');
    await delivery?.then(
      (session) => session.close(),
      () => {},
    );
  };
}
