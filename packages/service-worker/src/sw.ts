/// <reference lib="webworker" />
/**
 * rifty Service Worker. Lifecycle (install/activate/claim), ping handler for
 * liveness (with version echo for drift detection — ADR-0016/ADR-0040), and
 * the `/preview/<port>/*` fetch interceptor that forwards requests to the
 * controlled window client.
 */

import { createControlPingHandler } from './control-ping.ts';
import { installPreviewInterceptor } from './preview-bridge.ts';
import { previewPrefixFromServiceWorkerUrl } from './preview-configuration.ts';
import { SW_CLAIM, SW_FRAME_VERSION, SW_ROUTING_VERSION } from './protocol.ts';
import { installSyncFsInterceptor } from './sync-fs-bridge.ts';

declare const self: ServiceWorkerGlobalScope;
const previewPrefix = previewPrefixFromServiceWorkerUrl(self.location.href);

self.addEventListener('install', (event: ExtendableEvent) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event: ExtendableEvent) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', createControlPingHandler(undefined, previewPrefix));
self.addEventListener('message', (event: ExtendableMessageEvent) => {
  const { type, frameVersion, routingVersion } = event.data ?? {};
  if (type !== SW_CLAIM) return;
  if (frameVersion !== SW_FRAME_VERSION || routingVersion !== SW_ROUTING_VERSION) return;
  event.waitUntil(self.clients.claim());
});

installPreviewInterceptor(self, previewPrefix);
installSyncFsInterceptor(self);
