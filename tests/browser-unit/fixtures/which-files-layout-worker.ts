/// <reference lib="webworker" />
/**
 * The OPFS per-file layout (SDK `initBackend()` without storage) keeps modes in memory only: a launcher
 * written 0o755 reads 0o644 in the next realm. `seed` writes it; `ask`, in a new Worker as after a
 * reload, asks the terminal's `which`, `command -v` and `test -x` of it, and sh's `command -v`
 * (bash's names a file without its bit too). See which-files-layout.spec.ts.
 */
// First: before the vfs loads.
import './blob-read-seam.ts';

import { Shell } from '@riftydev/shell';
import { syncMirror } from '@riftydev/vfs';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { settleOpfsSetup } from './opfs-setup.ts';

declare const self: DedicatedWorkerGlobalScope;

export interface WhichFilesLayoutRequest {
  readonly step: 'seed' | 'ask' | 'replica';
  readonly dir: string;
}

const LAUNCHER = '/p/node_modules/.bin/eslint';

self.onmessage = async ({ data }: MessageEvent<WhichFilesLayoutRequest>) => {
  try {
    const origin = await navigator.storage.getDirectory();
    if (data.step === 'seed')
      await origin.removeEntry(data.dir, { recursive: true }).catch(() => {});
    const root = await origin.getDirectoryHandle(data.dir, { create: true });
    if (data.step === 'replica') {
      await installOpfsFs(root, { layout: 'replica' });
      syncMirror().writeFileSync('/f', new Uint8Array(1), 0o755);
      self.postMessage({ says: 'modeKept' in syncMirror().statSync('/f') });
      return;
    }
    const { fsSync } = await installOpfsFs(root);
    if (data.step === 'seed') {
      fsSync.mkdirSync('/p/node_modules/.bin', { recursive: true });
      fsSync.writeFileSync(LAUNCHER, new TextEncoder().encode('#!/usr/bin/env node\n'), 0o755);
      await settleOpfsSetup(fsSync);
      self.postMessage({ mode: (fsSync.statSync(LAUNCHER).mode ?? 0) & 0o777 });
      return;
    }
    const shell = new Shell({ cwd: '/p', env: { PATH: '/usr/bin:/bin' } });
    const mode = (fsSync.statSync(LAUNCHER).mode ?? 0) & 0o777;
    const { modeKept } = syncMirror().statSync(LAUNCHER);
    const asked: Record<string, unknown> = { mode, modeKept };
    for (const line of [
      'which eslint',
      'command -v eslint',
      'test -x node_modules/.bin/eslint; echo $?',
    ]) {
      const { exitCode, stdout, stderr } = await shell.run(line);
      asked[line] = [exitCode, stdout, stderr];
    }
    const sh = new Shell({
      cwd: '/p',
      env: { PATH: 'node_modules/.bin:/usr/bin:/bin' },
      binSh: true,
      shName: 'sh',
    });
    const { exitCode, stdout, stderr } = await sh.run('command -v eslint');
    asked['sh: command -v eslint'] = [exitCode, stdout, stderr];
    self.postMessage(asked);
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    });
  }
};
