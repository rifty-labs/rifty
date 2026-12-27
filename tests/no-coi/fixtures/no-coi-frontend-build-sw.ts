/// <reference lib="webworker" />
/**
 * The frontend-build set's service worker (epic no-coi-composable-sandbox, map item 6): the stock
 * SW's lifecycle and ping, and the sync-fs bridge child processes need; preview routing (net's) left
 * out. It states its parts in the sync-fs handshake's answer, so a page refuses a preview by name.
 * Served by the no-COI lane at `/no-coi-frontend-build-sw.js`, bundled from these sources.
 */
import { installServiceWorkerLifecycle } from '../../../packages/service-worker/src/sw-lifecycle.ts';
import { installSyncFsInterceptor } from '../../../packages/service-worker/src/sync-fs-bridge.ts';

declare const self: ServiceWorkerGlobalScope;

installServiceWorkerLifecycle(self);
installSyncFsInterceptor(self, ['sync-fs']);
