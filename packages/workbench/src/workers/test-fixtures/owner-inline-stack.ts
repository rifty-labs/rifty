import { planShadowSubstitutionsFromLockfile } from '@riftydev/npm-client/internal';
import { type VfsMutationIntent, guardVfsMutations } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { installArtifactIdentity } from '../../glue/install-artifact-identity.ts';
import { createInstallStampAuthority } from '../../glue/install-stamp-authority.ts';
import { createPackageMutationExecutor } from '../../glue/package-mutation-executor.ts';
import { SyncMirrorVfs } from '../../glue/sync-mirror-vfs.ts';
import { definePlaygroundProject } from '../../workbench/internal/playground-project-definition.ts';
import type { OwnerProjectVfsFrame } from '../../workbench/project-vfs-protocol.ts';
import { createOwnerVfsAuthorityComposition } from '../owner-vfs-authority.ts';
import {
  type PackageAcquisitionAdapter,
  type PackageAcquisitionProject,
  createPackageAcquisitionAuthority,
} from '../package-acquisition-authority.ts';
import { createPlaygroundProjectAuthority } from '../playground-project-authority.ts';
import { createWorkbenchOwnerChildVfsMutationGuard } from '../workbench-owner-child-vfs.ts';
import { type WorkbenchProjectVfs, createWorkbenchProjectVfs } from '../workbench-project-vfs.ts';

/** The owner's real write path for ADR-0667 rows: owner VFS authority, package FIFO, project VFS,
 * Playground catalog, child guard. Only the package adapter's operations are the rows' to hold. */

export const encoder = new TextEncoder();
export const decoder = new TextDecoder();
export const OTHER_ROOT = '/projects/other';
export const OTHER: PackageAcquisitionProject = {
  projectId: 'other',
  root: OTHER_ROOT,
  slug: 'other',
  identity: installArtifactIdentity,
};
export const PACKAGE_JSON = '{"name":"other","version":"1.0.0"}\n';
export const PLAN = Object.freeze({
  kind: 'vite',
  id: 'scratch',
  starterId: 'starter-a',
  templateId: 'vite-template-v1',
  files: {
    '/index.html': '<main>inline write</main>\n',
    '/package.json': '{"scripts":{"dev":"vite"},"devDependencies":{"vite":"8.0.0"}}\n',
    '/src/main.ts': 'export {};\n',
  },
  devDependencies: { vite: '8.0.0' },
  port: 5173,
  firstMaterialization: { kind: 'install' },
} as const);

export interface Gate {
  /** Settles when the held operation reached its hold. */
  readonly entered: Promise<void>;
  hold(): Promise<void>;
  open(): void;
}

export function gate(): Gate {
  let enter!: () => void;
  let open!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    entered,
    hold: () => {
      enter();
      return opened;
    },
    open: () => open(),
  };
}

/** Microtask turns until `value` settles; 0 = answered in the call's turn. */
export async function turns(value: unknown): Promise<number> {
  if (!(value instanceof Promise)) return 0;
  let done = false;
  value.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  let count = 0;
  while (!done) {
    await Promise.resolve();
    count += 1;
  }
  return count;
}

/** Storage durability: when a flush answers is the storage's moment; a row may hold it. */
export class HeldFlushFs extends MemoryFsSync {
  held: Gate | null = null;
  async flush(): Promise<{ readonly failures: readonly never[]; readonly total: 0 }> {
    await this.held?.hold();
    return { failures: [], total: 0 };
  }
}

export const NO_SHADOWS = planShadowSubstitutionsFromLockfile({ lockfileVersion: 3, packages: {} });

/** A guest RPC arrives as its own task (sync-RPC wakes are tasks). */
export const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export async function stack(options: { readonly warm?: false } = {}) {
  const storage = new HeldFlushFs();
  const composition = createOwnerVfsAuthorityComposition(storage, {
    ownerEpoch: 'owner-inline-write-fault',
    initialRoots: ['/', '/.rifty'],
  });
  const { authority, appliedMutations, installStampClaims } = composition;
  authority.mkdirSync(OTHER_ROOT, { recursive: true });
  authority.writeFileSync(`${OTHER_ROOT}/package.json`, encoder.encode(PACKAGE_JSON));
  const stamps = createInstallStampAuthority({
    vfs: new SyncMirrorVfs(),
    fsSync: authority,
    claimIo: installStampClaims,
  });
  /** What the operations queued ahead do; each row sets the one it holds. */
  const ahead: {
    install: PackageAcquisitionAdapter['install'];
    reset: () => Promise<void>;
    switchProject: () => Promise<void>;
  } = {
    install: async () => {
      throw new Error('no install in this row');
    },
    reset: async () => {},
    switchProject: async () => {},
  };
  const packages = createPackageAcquisitionAuthority({
    stamps,
    stampTransition: { flush: () => authority.flush() },
    adapter: {
      readPackageLock: async () => ({ lockfileVersion: 3, packages: {} }),
      planSnapshotRestore: async () => ({ status: 'rejected', reason: 'not offered' }),
      install: (command, execution) => ahead.install(command, execution),
      reset: () => ahead.reset(),
      switchProject: () => ahead.switchProject(),
    },
  });
  let stage = 0;
  const playground = await createPlaygroundProjectAuthority({
    ...composition,
    persistence: 'required',
    now: () => '2026-12-25T00:00:00.000Z',
    createStageId: () => `inline-stage-${String(++stage)}`,
    acquisition: Object.freeze({
      ensure: async () => Object.freeze({ kind: 'install' as const, snapshotFailures: [] }),
    }),
    projectSave: packages,
  });
  const definition = definePlaygroundProject(PLAN, {
    apiBaseUrl: 'https://playground.invalid/app/',
    clientUrl: 'https://playground.invalid/app/index.html',
  });
  await playground.createScratch({ definition });
  const opened = await playground.openProject(definition);
  const root = opened.projectRoot;
  const project: PackageAcquisitionProject = {
    projectId: 'scratch',
    root,
    slug: 'scratch',
    identity: installArtifactIdentity,
  };
  const mutations = createPackageMutationExecutor({
    packages,
    fs: authority,
    assertPortablePaths: (paths) => authority.assertPortablePaths(paths),
    activeProject: () => project,
  });
  const fatal: Error[] = [];
  const frames: OwnerProjectVfsFrame[] = [];
  const vfs = createWorkbenchProjectVfs({
    projectRoot: root,
    publicRoot: '/home/project',
    authority,
    appliedMutations,
    packageMutations: mutations,
    durability: 'ephemeral',
    emit: (frame) => void frames.push(frame),
    recordMutationNow: (kind, treeRevision, intents) =>
      playground.recordMutationNow({
        kind,
        project: opened,
        treeRevision,
        ...(intents === undefined ? {} : { intents }),
      }),
    fatal: (error) => {
      fatal.push(error);
    },
  });
  vfs.publishSnapshot();
  let active: { readonly root: string; readonly vfs: WorkbenchProjectVfs } | null = { root, vfs };
  const guard = createWorkbenchOwnerChildVfsMutationGuard({ activeProject: () => active });
  const order: string[] = [];
  /** One guest file write, through the child guard as the sync-RPC handler calls it. */
  const write = (name: string, during?: () => void) => {
    const path = `${root}/src/${name}`;
    const intents: readonly VfsMutationIntent[] = [{ kind: 'write', path }];
    return guardVfsMutations(guard, intents, () => {
      during?.();
      authority.writeFileSync(path, encoder.encode(name));
      order.push(`${name} applied`);
      return null;
    });
  };
  const read = (name: string): string | null => {
    const path = `${root}/src/${name}`;
    return authority.existsSync(path) ? decoder.decode(authority.readFileBytesSync(path)) : null;
  };
  if (options.warm !== false) {
    // The first guest edit marks Scratch dirty: a catalog write, today's path. Settle it.
    await write('warm.txt');
    await nextTask();
  }
  return {
    storage,
    authority,
    packages,
    playground,
    opened,
    mutations,
    vfs,
    root,
    fatal,
    frames,
    ahead,
    order,
    guard,
    write,
    read,
    switchActive(next: typeof active) {
      active = next;
    },
  };
}

export type Stack = Awaited<ReturnType<typeof stack>>;
