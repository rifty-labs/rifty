import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import {
  decodeOwnerVfsError,
  handleOwnerVfsCommitRequest,
  handleOwnerVfsDurabilityRequest,
} from '../../../../packages/workbench/src/glue/owner-vfs-ipc.ts';
import type {
  HostCommitAck,
  HostCommitRequest,
  OwnerVfsDurabilityReceipt,
} from '../../../../packages/workbench/src/glue/owner-vfs-protocol.ts';
import {
  type VfsCommitOwner,
  createVfsCommitCoordinator,
} from '../../../../packages/workbench/src/glue/vfs-commit-coordinator.ts';
import { collectSnapshot } from '../../../../packages/workbench/src/glue/vfs-snapshot-port.ts';
import { SnapshotFs } from '../../../../packages/workbench/src/workbench/internal/snapshot-fs.ts';
import { createProjectFileVersionBoundary } from '../../../../packages/workbench/src/workbench/project-file-boundary.ts';
import { createProjectFilesController } from '../../../../packages/workbench/src/workbench/project-files.ts';
import { createOwnerVfsAuthority } from '../../../../packages/workbench/src/workers/owner-vfs-authority.ts';
import {
  atomicDirectory,
  atomicFile,
  projectReads,
} from '../../../../packages/workbench/src/workers/workbench-project-vfs-reads.ts';
import {
  createPlaygroundFileMutations,
  createPlaygroundProjectMirror,
} from '../adapters/playground-project-view.ts';
import { runClipboardActions } from '../components/file-explorer-core.ts';
import { planClipboardPaste, targetDirectoryForExplorerRow } from './file-manager-clipboard.ts';

// Axis `unbounded-read` at the page→owner storage boundary (H04): a folder copy walks its source
// as it writes, so a copy into itself finds what it just made. Real owner (Memory VFS), commit
// coordinator, ProjectFiles, mirror and mutations; only the worker hop is a direct call.
const ROOT = '/.rifty/workbench/projects/p-1';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
// Test-side bound: ends a runaway paste red instead of hanging the file. Not a product limit.
const COMMIT_BOUND = 64;

function harness() {
  const authority = createOwnerVfsAuthority(new MemoryFsSync(), { ownerEpoch: 'owner-h04' });
  authority.mkdirSync(`${ROOT}/src/lib`, { recursive: true });
  authority.writeFileSync(`${ROOT}/src/main.ts`, encoder.encode('main'));
  authority.writeFileSync(`${ROOT}/src/lib/util.ts`, encoder.encode('util'));
  const snapshots = new SnapshotFs(ROOT);
  snapshots.bindOwner(authority.ownerEpoch, ROOT);
  const publish = () => snapshots.update(collectSnapshot(authority, ROOT));
  publish();

  const commits: HostCommitRequest[] = [];
  const owner: VfsCommitOwner = {
    ownerEpoch: authority.ownerEpoch,
    isAlive: () => true,
    closed: new Promise<never>(() => {}),
    applyHostCommit(request) {
      commits.push(request);
      if (commits.length > COMMIT_BOUND) {
        return Promise.reject(new Error(`test bound: ${COMMIT_BOUND} owner commits`));
      }
      return new Promise<HostCommitAck>((resolve, reject) => {
        handleOwnerVfsCommitRequest({
          message: { type: 'rifty:owner-vfs-commit', request },
          admit: (candidate) =>
            authority.admitHostCommit(candidate, (owned, apply) => apply(owned), publish),
          send: (message) => {
            if (message.ok) resolve(message.ack);
            else reject(decodeOwnerVfsError(message.error));
          },
        });
      });
    },
    durabilityBarrier(treeRevision) {
      return new Promise<OwnerVfsDurabilityReceipt>((resolve, reject) => {
        void handleOwnerVfsDurabilityRequest({
          message: {
            type: 'rifty:owner-vfs-durability',
            barrierId: `barrier-${treeRevision}`,
            ownerEpoch: authority.ownerEpoch,
            treeRevision,
          },
          current: () => ({
            ownerEpoch: authority.ownerEpoch,
            treeRevision: authority.treeRevision,
          }),
          durability: 'ephemeral',
          flush: () => authority.flush(),
          send: (message) => {
            if (message.ok) resolve(message.receipt);
            else reject(decodeOwnerVfsError(message.error));
          },
        });
      });
    },
  };
  const committer = createVfsCommitCoordinator({
    captureOwner: () => owner,
    subscribeSnapshots: (listener) => snapshots.subscribeRevisions(listener),
    timeoutMs: 5_000,
  });
  const reads = projectReads({ authority, publicRoot: '/workspace', projectRoot: ROOT });
  const { files } = createProjectFilesController({
    projectRoot: ROOT,
    versions: createProjectFileVersionBoundary('h04'),
    snapshots,
    committer,
    readVersionedFile: async (path) => atomicFile(reads, path),
    readVersionedDirectory: async (path) => atomicDirectory(reads, path),
  });
  const mirror = createPlaygroundProjectMirror(files);
  const mutations = createPlaygroundFileMutations(files, mirror, async () => {});

  /** FileExplorer: copyRow on `source`, then pasteIntoRow on the folder row `target`. */
  const copyPaste = async (source: string, target: string): Promise<void> => {
    const targetDir = targetDirectoryForExplorerRow({ kind: 'dir', path: target });
    const plan = planClipboardPaste(mirror, { paths: [source], mode: 'copy' }, targetDir);
    await runClipboardActions(mutations, 'copy', plan.actions);
  };
  const tree = (): Record<string, string> =>
    Object.fromEntries(
      collectSnapshot(authority, ROOT).entries.map((entry) => [
        entry.path.slice(ROOT.length),
        entry.kind === 'file' ? decoder.decode(authority.readFileBytesSync(entry.path)) : 'dir',
      ]),
    );
  return { commits, copyPaste, tree };
}

describe('Explorer copy-paste of a folder into itself (H04)', () => {
  it('refuses with the reason, commits nothing to the owner and keeps the folder intact', async () => {
    const { commits, copyPaste, tree } = harness();
    const before = tree();

    await expect(copyPaste('/src', '/src')).rejects.toThrow(
      'cannot copy "/src" into itself at "/src"',
    );

    expect(commits).toEqual([]);
    expect(tree()).toEqual(before);
    expect(before).toMatchObject({ '/src/main.ts': 'main', '/src/lib/util.ts': 'util' });
  });

  it('still copies a folder pasted onto its parent, every file included', async () => {
    const { commits, copyPaste, tree } = harness();

    await copyPaste('/src', '/');

    expect(tree()).toMatchObject({
      '/src copy': 'dir',
      '/src copy/lib': 'dir',
      '/src copy/lib/util.ts': 'util',
      '/src copy/main.ts': 'main',
      '/src/main.ts': 'main',
      '/src/lib/util.ts': 'util',
    });
    const target = (commit: HostCommitRequest) =>
      commit.kind === 'rename' ? commit.targetPath : commit.path;
    expect(commits.map((commit) => [commit.kind, target(commit).slice(ROOT.length)])).toEqual([
      ['mkdir', '/src copy'],
      ['mkdir', '/src copy/lib'],
      ['write', '/src copy/lib/util.ts'],
      ['write', '/src copy/main.ts'],
    ]);
  });
});
