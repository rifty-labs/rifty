/// <reference lib="webworker" />
import { link } from '@riftydev/npm-client';
import { runNodeEntry } from '@riftydev/runtime-js/builtins/node-entry';
import { installProcessGlobals } from '@riftydev/runtime-js/builtins/process';
import { NotImplementedError, asyncVfs, syncMirror } from '@riftydev/vfs';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { SyncMirrorVfs } from '../../../packages/workbench/src/glue/sync-mirror-vfs.ts';

declare const self: DedicatedWorkerGlobalScope;

const code = (error: { code: string }) => error.code;

async function perFile(origin: FileSystemDirectoryHandle) {
  const { vfs: files, fsSync: direct } = await installOpfsFs(
    await origin.getDirectoryHandle(crypto.randomUUID(), { create: true }),
    { layout: 'files' },
  );
  await files.writeFile('/plain', 'text');
  const refusal = await files.symlink('plain', '/link').catch((error: unknown) => {
    if (!(error instanceof NotImplementedError)) throw error;
    return error.feature;
  });
  const plain = await files.readlink('/plain').catch(code);
  const missing = await files.readlink('/link').catch(code);
  installProcessGlobals();
  const fs = new SyncMirrorVfs();
  await link(fs, '/', [
    {
      name: 'cli',
      version: '1.0.0',
      dependencies: {},
      bin: 'main.cjs',
      files: {
        'main.cjs': new TextEncoder().encode("require('fs').writeFileSync('/ran',__filename)"),
      },
    },
  ]);
  await runNodeEntry({
    vfs: syncMirror(),
    cwd: '/',
    entryPath: '/node_modules/.bin/cli',
    bin: true,
  });
  const ran = await fs.readFileText('/ran');
  await direct.flush();
  direct.closeAll();
  return { refusal, plain, missing, ran };
}

/** A committed target changed on disk is refused, never answered from the index. */
async function damagedTarget(origin: FileSystemDirectoryHandle) {
  const root = await origin.getDirectoryHandle(crypto.randomUUID(), { create: true });
  const { vfs, fsSync } = await installOpfsFs(root, { layout: 'replica' });
  await vfs.symlink('committed', '/link');
  const segments = await root.getDirectoryHandle('.rifty-replica-v1');
  let changed = 0;
  for await (const [name, handle] of segments.entries()) {
    if (!name.startsWith('segment-')) continue;
    const file = handle as FileSystemFileHandle;
    const text = await (await file.getFile()).text();
    const at = text.indexOf('committed');
    if (at < 0) continue;
    const writer = await file.createWritable({ keepExistingData: true });
    await writer.write({ type: 'write', position: at, data: 'C' });
    await writer.close();
    changed++;
  }
  const answer = await vfs.readlink('/link').catch(code);
  fsSync.closeAll();
  return { changed, damaged: answer };
}

async function run(name: string, reopen: boolean) {
  const origin = await navigator.storage.getDirectory();
  const root = await origin.getDirectoryHandle(name, { create: !reopen });
  const files = reopen
    ? undefined
    : { ...(await perFile(origin)), ...(await damagedTarget(origin)) };
  const { fsSync, vfs, layoutIssue } = await installOpfsFs(root, { layout: 'replica' });
  const view = asyncVfs();
  if (!view || layoutIssue) throw new Error(layoutIssue?.summary ?? 'no paired view');
  if (reopen) {
    try {
      return {
        link: await view.readlink('/alias/tool'),
        text: await view.readFileText('/alias/tool'),
        broken: await view.readlink('/alias/broken'),
        stopped: await view.readlink('/alias/stopped').catch(code),
        failed: await view.readlink('/alias/failed').catch(code),
      };
    } finally {
      fsSync.closeAll();
    }
  }
  await vfs.mkdir('/bin');
  await vfs.writeFile('/cli', 'ok');
  await view.symlink('bin', '/alias');
  await view.symlink('../cli', '/alias/tool');
  fsSync.symlinkSync('../missing', '/bin/broken');
  const before = {
    ...files,
    barrier: await vfs.readlink('/bin/broken'),
    empty: await view.symlink('', '/alias/empty').catch(code),
    occupied: await view.symlink('other', '/alias/tool').catch(code),
    nonLink: await view.readlink('/cli').catch(code),
    parent: await vfs.readlink('/alias/tool').catch(code),
  };

  const open = FileSystemFileHandle.prototype.createWritable;
  FileSystemFileHandle.prototype.createWritable = function (options) {
    if (this.name.startsWith('segment-'))
      return Promise.reject(new DOMException('async link quota', 'QuotaExceededError'));
    return open.call(this, options);
  };
  const writing = vfs.symlink('lost', '/bin/failed').catch(code);
  const waiting = vfs.readlink('/bin/failed').catch(code);
  const failed = await writing;
  FileSystemFileHandle.prototype.createWritable = open;
  const fault = {
    failed,
    waiting: await waiting,
    live: syncMirror().readlinkSync('/alias/failed'),
    durable: await view.readlink('/alias/failed').catch(code),
    dirty: (await fsSync.flush()).total,
  };
  await view.rm('/alias/failed');
  const repaired = (await fsSync.flush()).total;

  // The segment exists. End the Worker before HEAD publishes it.
  let settled = false;
  FileSystemFileHandle.prototype.createWritable = async function (options) {
    const writer = await open.call(this, options);
    if (this.name === 'HEAD') {
      writer.close = () => {
        self.postMessage({ result: { ...before, ...fault, repaired, settled } });
        return new Promise<void>(() => {});
      };
    }
    return writer;
  };
  await view.symlink('interrupted', '/alias/stopped');
  settled = true;
  throw new Error('link published before HEAD');
}

self.onmessage = ({ data }) => {
  void run(data.name, data.reopen).then(
    (result) => self.postMessage({ result }),
    (error: unknown) => self.postMessage({ error: String(error) }),
  );
};
