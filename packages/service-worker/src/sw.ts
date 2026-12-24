/// <reference lib="webworker" />
/**
 * rifty Service Worker. Lifecycle (install/activate/claim), ping handler for
 * liveness (with version echo for drift detection — ADR-0016/ADR-0040), and
 * the `/preview/<port>/*` fetch interceptor that forwards requests to the
 * controlled window client.
 */

import { createControlPingHandler } from './control-ping.ts';
import { createPreviewInterceptor } from './preview-bridge.ts';
import { previewPrefixFromServiceWorkerUrl } from './preview-configuration.ts';
import {
  SW_CLAIM,
  SW_FRAME_VERSION,
  SW_ROUTING_VERSION,
  createTransportErrorToken,
} from './protocol.ts';
import { installSyncFsInterceptor } from './sync-fs-bridge.ts';

declare const self: ServiceWorkerGlobalScope;
const previewPrefix = previewPrefixFromServiceWorkerUrl(self.location.href);
// Per-SW-instance nonce (regenerated on SW idle-thread restart; page probes refresh via SW_PING on mismatch).
const transportErrorToken = createTransportErrorToken();

self.addEventListener('install', (event: ExtendableEvent) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event: ExtendableEvent) => {
  event.waitUntil(self.clients.claim());
});

const preview = createPreviewInterceptor(self, { previewPrefix, transportErrorToken });
self.addEventListener(
  'message',
  createControlPingHandler(
    undefined,
    previewPrefix,
    transportErrorToken,
    preview.isPreviewDocumentClient,
  ),
);
self.addEventListener('message', (event: ExtendableMessageEvent) => {
  const { type, frameVersion, routingVersion } = event.data ?? {};
  if (type !== SW_CLAIM) return;
  if (frameVersion !== SW_FRAME_VERSION || routingVersion !== SW_ROUTING_VERSION) return;
  event.waitUntil(self.clients.claim());
});

installSyncFsInterceptor(self);
