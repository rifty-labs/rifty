/// <reference lib="webworker" />
/**
 * The frontend-build set's service worker (epic no-coi-composable-sandbox, map item 6): the stock
 * SW's lifecycle and ping, and the sync-fs bridge child processes need; preview routing (net's) left
 * out. It states its parts in the sync-fs handshake's answer, so a page refuses a preview by name.
 * Served by the no-COI lane at `/no-coi-frontend-build-sw.js`, bundled from the parts' package entries.
 */
import { installServiceWorkerLifecycle } from '@riftydev/service-worker/internal/sw-lifecycle';
import { installSyncFsInterceptor } from '@riftydev/service-worker/internal/sw-sync-fs';

declare const self: ServiceWorkerGlobalScope;

installServiceWorkerLifecycle(self);
installSyncFsInterceptor(self, ['sync-fs']);
