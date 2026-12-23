// The active project's npm image overlay, mounted on its first shell line; with a mirror buffer, the image's
// metadata published for guest Workers at its owned root (ADR-0628).
import { ShmMirrorPublisher } from '@riftydev/vfs/internal';
import { guestPrivateRoot } from './guest-layout.ts';
import { type NoCoiProjectFsInner, createNoCoiProjectFs } from './no-coi-project-fs.ts';

/** Under it the overlay answers from the image alone, and refuses every write (`npmMount`). */
export const NPM_IMAGE_MIRROR_ROOT = '/usr/local/lib/node_modules/npm';

export interface ProjectNpmOptions {
  readonly authority: NoCoiProjectFsInner;
  readonly root: string;
  readonly url: string;
  readonly registry: string | undefined;
  /** Serializes the first use across PTYs (the package FIFO). */
  readonly serialize: (signal: AbortSignal, mount: () => Promise<void>) => Promise<unknown>;
  /** Made at owner start, inherited by every Worker; `null` without growable shared memory. */
  readonly mirror: SharedArrayBuffer | null;
}

export function createProjectNpm(options: ProjectNpmOptions) {
  const { authority, root, url, mirror } = options;
  const base = guestPrivateRoot(root);
  const mounted = createNoCoiProjectFs(authority);
  let publisher: ShmMirrorPublisher | null = null;
  let closed = false;
  return {
    fs: mounted.fs,
    registry: options.registry,
    async prepare(signal: AbortSignal) {
      if (mounted.imageMounted) return;
      await options.serialize(signal, async () => {
        signal.throwIfAborted();
        if (closed) throw new Error('npm image: project closed');
        if (mounted.imageMounted) return;
        const { fetchNpmImage, npmMount } = await import('./npm-image.ts');
        const image = await fetchNpmImage(url, signal, base);
        mounted.mount(npmMount(authority, image, base));
        // Nothing writes the image after this: its only holder is the mount, which refuses writes.
        if (mirror === null || closed) return;
        publisher = new ShmMirrorPublisher(image, { buffer: mirror });
        publisher.cover(`${base}${NPM_IMAGE_MIRROR_ROOT}`);
      });
    },
    /** Project close or failed open: guests ask the owner from the next call on. */
    close() {
      closed = true;
      publisher?.uncover();
      publisher = null;
    },
  };
}

export type ProjectNpm = ReturnType<typeof createProjectNpm>;
