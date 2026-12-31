import type { RuntimeEvent } from '@riftydev/runtime-js';
import {
  PREVIEW_BASE,
  type ToolchainPreview,
  mountToolchainPreview,
} from './sandbox-service-worker.ts';

/** Ports the net gives a `listen(0)`: opened again, such a server has another one. */
const EPHEMERAL_MIN = 49152;

/**
 * The ports the sandbox's Worker has open, each with a preview (ADR-0706): the page hears of a port
 * once its URL works.
 */
export function createSandboxPreviews(ownerToken: string, emit: (event: RuntimeEvent) => void) {
  const mounts = new Map<number, ToolchainPreview>();
  /** `startBin`'s own. */
  const asked = new Set<number>();
  const routed = new Set<number>();
  /** All the Worker has open now. */
  let open: readonly number[] = [];
  let told = '';
  const tear = (port: number): void => {
    const preview = mounts.get(port);
    // First: one that cannot say goodbye is gone all the same.
    mounts.delete(port);
    routed.delete(port);
    preview?.tear();
  };
  /** The set as it is now, once each URL in it works; what it was meanwhile is not told. */
  const tell = (): void => {
    if (open.join() === told || !open.every((port) => routed.has(port))) return;
    told = open.join();
    emit({
      type: 'ports',
      ports: open.map((port) => ({ port, previewUrl: `${PREVIEW_BASE}${port}/` })),
    });
  };
  const mount = (port: number): ToolchainPreview => {
    const mounted = mounts.get(port);
    if (mounted !== undefined) return mounted;
    // `mounts` is the sandbox's own, whatever Worker it runs.
    const preview = mountToolchainPreview(port, ownerToken, mounts);
    mounts.set(port, preview);
    // One whose files did not come is never told: its URL does not work. `startBin` says why.
    preview.routed.then(
      () => {
        if (mounts.get(port) !== preview) return;
        routed.add(port);
        tell();
      },
      () => {},
    );
    return preview;
  };
  return {
    async mount(port: number): Promise<{ readonly port: number; readonly previewUrl: string }> {
      asked.add(port);
      const preview = mount(port);
      await preview.routed;
      // Its Worker went meanwhile, and the port may be the next one's: the start fails as one that
      // was still on its way.
      if (mounts.get(port) !== preview)
        throw Object.assign(new Error('Worker was disposed'), {
          name: 'WorkerTerminated',
          effects: { applied: 'unknown', persistence: 'unknown' },
        });
      return { port, previewUrl: `${PREVIEW_BASE}${port}/` };
    },
    show(ports: readonly number[]): void {
      open = ports;
      for (const port of ports) mount(port);
      // Another closed port keeps its preview: a dev server that restarts opens it again, and its page
      // reloads at once.
      for (const port of [...mounts.keys()])
        if (port >= EPHEMERAL_MIN && !ports.includes(port) && !asked.has(port)) tear(port);
      tell();
    },
    /** The Worker is gone. */
    clear(): void {
      for (const port of [...mounts.keys()]) tear(port);
      asked.clear();
      open = [];
      tell();
    },
  };
}
