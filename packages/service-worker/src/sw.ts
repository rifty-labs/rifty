/// <reference lib="webworker" />
/**
 * rifty Service Worker, stock composition (`./sw`): the lifecycle and ping, preview routing
 * (`/preview/<port>/*` forwarded to its owner; net's part) and the sync-fs bridge child processes
 * need. A composition without preview routing calls the same parts less `createPreviewInterceptor`
 * (the frontend-build set's: `tests/no-coi/fixtures/no-coi-frontend-build-sw.ts`).
 */

import { createPreviewInterceptor } from './preview-bridge.ts';
import { previewPrefixFromServiceWorkerUrl } from './preview-configuration.ts';
import { createTransportErrorToken } from './protocol.ts';
import { installServiceWorkerLifecycle } from './sw-lifecycle.ts';
import { installSyncFsInterceptor } from './sync-fs-bridge.ts';

declare const self: ServiceWorkerGlobalScope;
const previewPrefix = previewPrefixFromServiceWorkerUrl(self.location.href);
// Per-SW-instance nonce (regenerated on SW idle-thread restart; page probes refresh via SW_PING on mismatch).
const transportErrorToken = createTransportErrorToken();

// First: preview routing can answer the first request of a client it does not know (ADR-0690).
installSyncFsInterceptor(self, ['sync-fs', 'preview']);
const preview = createPreviewInterceptor(self, { previewPrefix, transportErrorToken });
installServiceWorkerLifecycle(self, {
  previewPrefix,
  transportErrorToken,
  isPreviewDocumentClient: preview.isPreviewDocumentClient,
});
