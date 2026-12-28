import { registerPort, unregisterPort } from '@riftydev/net';
import { bridgeCrossRealmPreview } from '@riftydev/net/page';
import { mountPlaygroundPreviewBridge } from './preview-bridge-wiring.ts';

/**
 * Mount one page-side SW → cross-realm preview route. The owner token selects
 * the current page registration; the table of ports, the server's process. Mounts of one `project` share
 * its cookies.
 */
export function wirePreviewBridge(
  port: number,
  ownerToken: string,
  previewPrefix?: string,
  project?: object,
): () => void {
  const previewBridge = bridgeCrossRealmPreview(port, {
    ...(previewPrefix === undefined ? {} : { previewPrefix }),
    ...(project && { project }),
  });
  registerPort(port, previewBridge);
  const tearSwBridge = mountPlaygroundPreviewBridge(previewBridge, {
    ownerToken,
    ports: [port],
  });
  return (): void => {
    tearSwBridge();
    unregisterPort(port);
    previewBridge.dispose();
  };
}
