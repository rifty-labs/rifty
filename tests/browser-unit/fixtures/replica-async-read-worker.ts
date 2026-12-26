/// <reference lib="webworker" />
/**
 * An embedder's composition over the OPFS replica: `initBackend({ namespace })`
 * pairs `ReplicaVfs` as the ambient async view, a `Shell` without `fileSystem`
 * runs `git` through it. See replica-async-read.spec.ts.
 */
// First: before the vfs loads.
import { blobRead } from './blob-read-seam.ts';

import { Buffer } from '@riftydev/runtime-js/builtins/buffer';
import { Shell } from '@riftydev/shell';
import { OpfsFsSync, asyncVfs, initBackend, syncMirror, syncStore } from '@riftydev/vfs';
import { InstallMirrorVfs } from '../../../packages/workbench/src/glue/install-mirror-vfs.ts';

declare const self: DedicatedWorkerGlobalScope;
// Every rifty host installs Node's Buffer (owner, kernel, isolate guest); `git` needs it and a bare
// Worker lacks it (backlog shell/shell-git-bare-worker-buffer).
Object.assign(globalThis, { Buffer });
const text = (value: string) => new TextEncoder().encode(value);
const failed = (error: Error) => error.message;

self.onmessage = async ({ data }: MessageEvent<{ readonly namespace: string }>) => {
  try {
    const origin = await navigator.storage.getDirectory();
    await origin.removeEntry(data.namespace, { recursive: true }).catch(() => {});
    await initBackend({ persistence: 'required', namespace: data.namespace });
    const shell = new Shell({});
    const git = await shell.run(
      // `git init`'s own line differs from git's (backlog shell/git-init-output): redirected away.
      'mkdir -p /w && cd /w && git init > /init.out && echo hi > a && git add a && git status --porcelain',
    );
    const view = asyncVfs();
    const store = syncStore();
    if (!view || !(store instanceof OpfsFsSync)) throw new Error('no replica pair');
    const fs = syncMirror();
    for (const dir of ['/r/d1', '/r/m', '/r/gone']) fs.mkdirSync(dir, { recursive: true });
    for (const [path, value] of [
      ['/r/d1/f', 'D'],
      ['/r/gone/child', 'G'],
      ['/r/target', 'old'],
    ] as const)
      fs.writeFileSync(path, text(value));
    fs.symlinkSync('/r/target', '/r/ln');
    await store.flush(); // admitted: each write below falls inside a spacing
    await new Promise((resolve) => setTimeout(resolve, 2)); // a later mtime
    // One write, one read: each read's own barrier admits only what came before it.
    const reads: Record<string, unknown> = {};
    fs.writeFileSync('/r/f1', text('one'));
    reads.readFile = await view.readFileText('/r/f1').catch(failed);
    fs.writeFileSync('/r/f2', text('two!'));
    reads.statSize = await view.stat('/r/f2').then((stat) => stat.size, failed);
    fs.writeFileSync('/r/f3', text('3'));
    reads.readdir = (await view.readdir('/r')).some((entry) => entry.name === 'f3');
    fs.writeFileSync('/r/f4', text('4'));
    reads.exists = await view.exists('/r/f4');
    fs.renameSync('/r/f1', '/r/g1');
    reads.renameSourceGone = !(await view.exists('/r/f1'));
    fs.renameSync('/r/f2', '/r/g2');
    reads.renameDestination = await view.readFileText('/r/g2').catch(failed);
    fs.renameSync('/r/d1', '/r/d2');
    reads.dirRenameChild = await view.readFileText('/r/d2/f').catch(failed);
    fs.writeFileSync('/r/m/new', text('n'));
    reads.dirMtime = (await view.stat('/r/m')).mtime === fs.statSync('/r/m').mtime;
    fs.rmSync('/r/gone', { recursive: true });
    reads.removedWithParent = !(await view.exists('/r/gone/child'));
    fs.writeFileSync('/r/target', text('new'));
    reads.throughLink = await view.readFileText('/r/ln').catch(failed);
    // The no-COI installer's bin claims (npm-client linker: per claim `mkdir -p .bin`, then its shim):
    // the next claim finds the last shim pending, behind a commit in flight. Its directory lookup
    // waits for neither, and the directory it finds durable gets no op.
    fs.mkdirSync('/r/.bin', { recursive: true });
    await store.flush();
    const install = new InstallMirrorVfs(store, view);
    const createWritable = FileSystemFileHandle.prototype.createWritable;
    let release: (() => void) | undefined;
    FileSystemFileHandle.prototype.createWritable = async function (...args) {
      FileSystemFileHandle.prototype.createWritable = createWritable;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return Reflect.apply(createWritable, this, args);
    };
    fs.writeFileSync('/r/held', text('h'));
    const held = store.flush();
    while (!release) await new Promise((resolve) => setTimeout(resolve, 0));
    await install.writeFile('/r/.bin/a', 'shim a');
    let heldSettled = false;
    void held.then(() => {
      heldSettled = true;
    });
    // Waiting for the held commit would end only at the report timeout, with it.
    await install.mkdir('/r/.bin', { recursive: true });
    reads.binClaim = { waited: heldSettled, clean: store.isPersistenceClean('/r/.bin') };
    release();
    await held;
    // A directory's stat called with a child pending, whose commit lands while the store read is
    // out: it still answers the mtime that child gave the directory.
    fs.mkdirSync('/r/t', { recursive: true });
    await store.flush();
    await new Promise((resolve) => setTimeout(resolve, 2)); // a later mtime
    FileSystemFileHandle.prototype.createWritable = async function (...args) {
      FileSystemFileHandle.prototype.createWritable = createWritable;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return Reflect.apply(createWritable, this, args);
    };
    release = undefined;
    fs.writeFileSync('/r/t/c', text('c'));
    const childCommit = store.flush();
    while (!release) await new Promise((resolve) => setTimeout(resolve, 0));
    const arrayBuffer = blobRead.arrayBuffer;
    let readOut: (() => void) | undefined;
    let resume: (() => void) | undefined;
    blobRead.arrayBuffer = async function (...args) {
      blobRead.arrayBuffer = arrayBuffer;
      readOut?.();
      await new Promise<void>((resolve) => {
        resume = resolve;
      });
      return Reflect.apply(arrayBuffer, this, args);
    };
    const statOut = new Promise<void>((resolve) => {
      readOut = resolve;
    });
    const stat = view.stat('/r/t');
    await statOut;
    release();
    await childCommit;
    resume?.();
    reads.dirMtimeAcrossCommit = (await stat).mtime === fs.statSync('/r/t').mtime;
    // Last (it closes the store): reads started before closeAll() in the same turn complete, as on main.
    fs.writeFileSync('/r/t/z', text('z'));
    await store.flush();
    const beforeClose = [
      view.readFileText('/r/t/z'),
      view.stat('/r/t/z').then((stat) => stat.size),
      view.readdir('/r/t').then((entries) => entries.length),
      view.exists('/r/t/z'),
    ];
    store.closeAll();
    reads.beforeClose = await Promise.all(beforeClose.map((read) => read.catch(failed)));
    self.postMessage({
      ok: true,
      result: { git: { exitCode: git.exitCode, stdout: git.stdout, stderr: git.stderr }, reads },
    });
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.stack : String(error) });
  }
};
