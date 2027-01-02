/// <reference lib="webworker" />
/**
 * E60: a project saved before modes (ADR-0596): its OPFS replica is the codec of 6a93cbc97's
 * `mode: null` segment and HEAD (`packages/vfs/src/opfs-replica-pre-change.fixture.ts`). Opened as the
 * Workbench opens a project, the terminal asks `which`, `command -v` and `test -x` of its launcher.
 * See replica-pre-change-bin.spec.ts.
 */
// First: before the vfs loads.
import './blob-read-seam.ts';

import { Shell } from '@riftydev/shell';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { PRE_CHANGE_BIN } from '../../../packages/vfs/src/opfs-replica-pre-change.fixture.ts';

declare const self: DedicatedWorkerGlobalScope;

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

async function write(dir: FileSystemDirectoryHandle, name: string, bytes: Uint8Array) {
  const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await writable.write(bytes);
  await writable.close();
}

self.onmessage = async ({ data }: MessageEvent<{ readonly dir: string }>) => {
  try {
    const origin = await navigator.storage.getDirectory();
    await origin.removeEntry(data.dir, { recursive: true }).catch(() => {});
    const root = await origin.getDirectoryHandle(data.dir, { create: true });
    const replica = await root.getDirectoryHandle('.rifty-replica-v1', { create: true });
    await write(replica, `segment-${PRE_CHANGE_BIN.digest}.bin`, bytesOf(PRE_CHANGE_BIN.segment));
    await write(replica, 'HEAD', bytesOf(PRE_CHANGE_BIN.head));
    const { fsSync } = await installOpfsFs(root, { layout: 'replica' });
    const asked: Record<string, unknown> = {
      mode: (fsSync.statSync('/p/node_modules/.bin/eslint').mode ?? 0) & 0o777,
    };
    const shell = new Shell({ cwd: '/p', env: { PATH: '/usr/bin:/bin' } });
    for (const line of [
      'which eslint',
      'command -v eslint',
      'test -x node_modules/.bin/eslint; echo $?',
    ]) {
      const { exitCode, stdout, stderr } = await shell.run(line);
      asked[line] = [exitCode, stdout, stderr];
    }
    self.postMessage(asked);
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    });
  }
};
