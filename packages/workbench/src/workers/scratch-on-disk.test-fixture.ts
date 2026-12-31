import type { FsSync, OpfsFsSync } from '@riftydev/vfs';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { expect, vi } from 'vitest';
import {
  type InstallStampAuthority,
  createInstallStampAuthority,
} from '../glue/install-stamp-authority.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { createPlaygroundProjectCatalog } from '../workbench/internal/playground-project-catalog.ts';
import { definePlaygroundProject } from '../workbench/internal/playground-project-definition.ts';
import { nativeReplica } from './native-replica.test-fixture.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { createPlaygroundProjectAuthority } from './playground-project-authority.ts';

export const encoder = new TextEncoder();
export const text = (fs: FsSync, path: string) =>
  new TextDecoder().decode(fs.readFileBytesSync(path));
export const definition = definePlaygroundProject(
  {
    kind: 'vite',
    id: 'scratch',
    starterId: 'starter',
    templateId: 'vite-template-v1',
    files: { '/package.json': '{}\n', '/src/main.ts': 'seed\n' },
    devDependencies: {},
    port: 5173,
    firstMaterialization: { kind: 'install' },
  },
  { apiBaseUrl: 'https://play.invalid/app/', clientUrl: 'https://play.invalid/app/index.html' },
);

/** The files of one origin across pages. `room`: the largest segment it takes. `pause`: writes wait. */
export function disk() {
  let room = Number.POSITIVE_INFINITY;
  let why = '';
  let gate: Promise<void> | null = null;
  let open = () => {};
  const directory = nativeReplica(async (step, size) => {
    if (step !== 'segment.write') return;
    await gate;
    if (size > room) throw new DOMException(why, 'QuotaExceededError');
  });
  return {
    directory,
    limit: (bytes: number, message = 'no room on the disk') => {
      room = bytes;
      why = message;
    },
    pause: () => {
      gate = new Promise((resolve) => {
        open = resolve;
      });
    },
    resume: () => {
      gate = null;
      open();
    },
    /** Lets go what waits now; what comes after it waits. */
    resumeOne: () => {
      const go = open;
      gate = new Promise((resolve) => {
        open = resolve;
      });
      go();
    },
    /** The write that waits never ends: its page is gone. */
    drop: () => {
      gate = null;
    },
  };
}

type Port = Parameters<typeof createPlaygroundProjectAuthority>[0]['acquisition'];
type Plan = Awaited<ReturnType<Port['ensure']>>;
/** Packages of a page that opens from a snapshot, over the real stamps. */
export type Acquire = (
  request: Parameters<Port['ensure']>[0],
  owner: { readonly stamps: InstallStampAuthority; readonly plan: Plan },
) => Promise<Plan>;

/** The owner of one page, with a Scratch of `of`, not opened. */
export async function scratchOwner(
  files: ReturnType<typeof disk>,
  reportMs?: number,
  of = definition,
  acquire?: Acquire,
) {
  const { fsSync } = await installOpfsFs(files.directory, {
    layout: 'replica',
    ...(reportMs === undefined ? {} : { ioReportTimeoutMs: reportMs }),
  });
  const composition = createOwnerVfsAuthorityComposition(fsSync, {
    initialRoots: ['/', '/.rifty'],
  });
  const { authority } = composition;
  const stamps = createInstallStampAuthority({
    vfs: new SyncMirrorVfs(),
    fsSync: authority,
    claimIo: composition.installStampClaims,
  });
  let stage = 0;
  const owner = await createPlaygroundProjectAuthority({
    ...composition,
    persistence: 'required',
    now: () => '2026-12-29T12:00:00.000Z',
    createStageId: () => `stage-${++stage}`,
    acquisition: {
      ensure: async (request) => {
        const plan = { kind: 'install' as const, snapshotFailures: [] };
        return acquire ? acquire(request, { stamps, plan }) : plan;
      },
    },
    projectSave: {
      projectSave: () => Promise.reject(new Error('no project is saved here')),
    },
  });
  const catalog = createPlaygroundProjectCatalog(owner);
  if (catalog.snapshot().scratch === null) await catalog.createScratch({ definition: of });
  return {
    fsSync,
    authority,
    owner,
    catalog,
    leave: async () => {
      expect((await fsSync.flush()).total).toBe(0);
      fsSync.closeAll();
      resetSyncMirror();
    },
  };
}

/** One page: opens the Scratch project; `edit` is the user's, through the project's own bookkeeping. */
export async function scratchPage(files: ReturnType<typeof disk>, reportMs?: number) {
  const page = await scratchOwner(files, reportMs);
  const { authority, owner } = page;
  const project = await owner.openProject(definition);
  return {
    ...page,
    project,
    main: `${project.projectRoot}/src/main.ts`,
    edit: async (path: string, value: string) => {
      authority.writeFileSync(path, encoder.encode(value));
      await owner.recordMutation({
        kind: 'file',
        project,
        treeRevision: owner.treeRevision(),
      });
    },
  };
}
export const failed = async (fs: OpfsFsSync) => (await fs.flush()).total;
/** The supplied report time: far over a stall of this process, whose writes are not slow. */
export const REPORT_MS = 400;
/** Until the store has reported the held write; `work` still waits then. */
export async function pastReport(fs: OpfsFsSync, work: Promise<unknown>) {
  let ended = false;
  const end = () => {
    ended = true;
  };
  work.then(end, end);
  await vi.waitFor(async () => expect(await failed(fs)).toBeGreaterThan(0), {
    timeout: 5_000,
    interval: 20,
  });
  // What waits hears of it in the same turn; a few more for its answer.
  for (let turn = 0; turn < 20; turn++) await new Promise((next) => setImmediate(next));
  expect(ended).toBe(false);
}
