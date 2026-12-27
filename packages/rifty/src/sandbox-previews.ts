import type { RuntimeEvent } from '@riftydev/runtime-js';
import { PREVIEW_BASE, mountToolchainPreview } from './sandbox-service-worker.ts';

/** Ports the net gives a `listen(0)`: opened again, such a server has another one. */
const EPHEMERAL_MIN = 49152;

/**
 * The ports the sandbox's Worker has open, each with a preview (ADR-0694): the page hears of a port
 * once its URL works.
 */
export function createSandboxPreviews(ownerToken: string, emit: (event: RuntimeEvent) => void) {
  const mounts = new Map<number, () => void>();
  /** `startBin`'s own. */
  const asked = new Set<number>();
  let told = '';
  const tear = (port: number): void => {
    mounts.get(port)?.();
    mounts.delete(port);
  };
  const tell = (ports: readonly number[]): void => {
    if (ports.join() === told) return;
    told = ports.join();
    emit({
      type: 'ports',
      ports: ports.map((port) => ({ port, previewUrl: `${PREVIEW_BASE}${port}/` })),
    });
  };
  const mount = (port: number): { readonly port: number; readonly previewUrl: string } => {
    if (!mounts.has(port)) mounts.set(port, mountToolchainPreview(port, ownerToken));
    return { port, previewUrl: `${PREVIEW_BASE}${port}/` };
  };
  return {
    mount(port: number) {
      asked.add(port);
      return mount(port);
    },
    /** All the Worker has open now. */
    show(ports: readonly number[]): void {
      for (const port of ports) mount(port);
      // Another closed port keeps its preview: a dev server that restarts opens it again, and its page
      // reloads at once.
      for (const port of [...mounts.keys()])
        if (port >= EPHEMERAL_MIN && !ports.includes(port) && !asked.has(port)) tear(port);
      tell(ports);
    },
    /** The Worker is gone. */
    clear(): void {
      for (const port of [...mounts.keys()]) tear(port);
      asked.clear();
      tell([]);
    },
  };
}
