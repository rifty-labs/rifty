// The active project's npm image overlay, mounted on its first shell line, or in the `fallback` mode by the
// first command rifty's own npm does not have; with a mirror buffer, the image's
// metadata and file bytes published for guest Workers at its owned root (ADR-0628).
import type { SyncRpcDispatcher } from '@riftydev/kernel';
import { ShmMirrorPublisher } from '@riftydev/vfs/internal';
import { NPM_ANALYSIS, NPM_MOUNT } from '../glue/npm-entry.ts';
import type { NpmImageMode } from '../glue/npm-image-mode.ts';
import { NPM_IMAGE_ROOT, guestPrivateRoot } from './guest-layout.ts';
import { type NoCoiProjectFsInner, createNoCoiProjectFs } from './no-coi-project-fs.ts';
import { emptyNpmImage, fetchNpmImage, npmMount } from './npm-image.ts';
import { bashMount } from './readonly-mount.ts';

/** Under it the overlay answers from the image alone, and refuses every write (`npmMount`). */
export const NPM_IMAGE_MIRROR_ROOT = NPM_IMAGE_ROOT;

export interface ProjectNpmOptions {
  readonly authority: NoCoiProjectFsInner;
  readonly root: string;
  readonly url: string;
  readonly registry: string | undefined;
  readonly mode?: NpmImageMode;
  /** `replace`: serializes the first use across PTYs (the package FIFO). */
  readonly serialize: (signal: AbortSignal, mount: () => Promise<void>) => Promise<unknown>;
  /** Made at owner start, inherited by every Worker; `null` without growable shared memory. */
  readonly mirror: SharedArrayBuffer | null;
}

export function withBash(authority: NoCoiProjectFsInner, root: string) {
  const mounted = createNoCoiProjectFs(authority);
  mounted.mount(bashMount(authority, guestPrivateRoot(root)));
  return mounted.fs;
}

export function createProjectNpm(options: ProjectNpmOptions) {
  const { authority, root, url, mirror, mode = 'replace' } = options;
  const replace = mode === 'replace';
  const base = guestPrivateRoot(root);
  const mounted = createNoCoiProjectFs(authority);
  let publisher: ShmMirrorPublisher | null = null;
  let analysis: Uint8Array | undefined;
  let closed = false;
  let full = false;
  let last: Promise<void> = Promise.resolve();
  // The guest layout has the prefix from the start; until the image comes it is there, without npm.
  mounted.mount(
    replace ? bashMount(authority, base) : npmMount(authority, emptyNpmImage(base), base, false),
  );
  return {
    fs: mounted.fs,
    registry: options.registry,
    mode,
    async prepare(signal: AbortSignal) {
      if (full) return;
      signal.throwIfAborted();
      const mount = async () => {
        signal.throwIfAborted();
        if (closed) throw new Error('npm image: project closed');
        if (full) return;
        const image = await fetchNpmImage(
          url,
          signal,
          base,
          replace ? undefined : { registry: options.registry ?? null },
        );
        mounted.mount(npmMount(authority, image.fs, base, replace));
        analysis = image.analysis;
        full = true;
        // Nothing writes the image after this: its only holder is the mount, which refuses writes.
        if (mirror === null || closed) return;
        publisher = new ShmMirrorPublisher(image.fs, { buffer: mirror });
        publisher.cover(`${base}${NPM_IMAGE_MIRROR_ROOT}`);
      };
      if (replace) return void (await options.serialize(signal, mount));
      // Beside rifty's npm: one at a time, but no install is waited for: who asks may have started it.
      last = last.then(mount, mount);
      const ended = new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      await Promise.race([last, ended]);
    },
    /** The mounted image's analysis table (ADR-0684); empty before the mount. */
    analysis: (): Uint8Array => analysis ?? new Uint8Array(0),
    /** Project close or failed open: guests ask the owner from the next call on. */
    close() {
      closed = true;
      publisher?.uncover();
      publisher = null;
    },
  };
}

export type ProjectNpm = ReturnType<typeof createProjectNpm>;

/**
 * A guest process asks for the image's analysis table (`npm.analysis`, ADR-0684); in `fallback`
 * mode a guest's npm process asks for the npm image (npm-process.ts).
 */
export function installProjectNpm(dispatcher: SyncRpcDispatcher, npm: ProjectNpm): () => void {
  dispatcher.register(NPM_ANALYSIS, () => npm.analysis());
  const calls = new Set<AbortController>();
  if (npm.mode === 'fallback')
    dispatcher.register(NPM_MOUNT, async (_request, caller): Promise<null> => {
      // A process that ends (Ctrl+C) takes its fetch with it: the package queue waits for that.
      const call = new AbortController();
      const end = () => call.abort();
      calls.add(call);
      caller?.detached?.addEventListener('abort', end, { once: true });
      try {
        await npm.prepare(call.signal);
      } finally {
        calls.delete(call);
        caller?.detached?.removeEventListener('abort', end);
      }
      return null;
    });
  return () => {
    for (const call of calls) call.abort();
    dispatcher.unregister(NPM_ANALYSIS);
    if (npm.mode === 'fallback') dispatcher.unregister(NPM_MOUNT);
  };
}
