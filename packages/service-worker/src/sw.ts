/// <reference lib="webworker" />
/**
 * rifty Service Worker, stock composition (`./sw`): the lifecycle and ping
 * (`./internal/sw-lifecycle`), preview routing (`/preview/<port>/*` forwarded to its owner; net's
 * part, `./internal/sw-preview`) and the sync-fs bridge child processes need
 * (`./internal/sw-sync-fs`). A composition without preview routing calls the same parts less
 * `installPreviewRouting` (the frontend-build set's: `tests/no-coi/fixtures/no-coi-frontend-build-sw.ts`).
 */

import { installServiceWorkerLifecycle } from './sw-lifecycle.ts';
import { installPreviewRouting } from './sw-preview.ts';
import { installSyncFsInterceptor } from './sync-fs-bridge.ts';

declare const self: ServiceWorkerGlobalScope;

// First: preview routing can answer the first request of a client it does not know (ADR-0690).
installSyncFsInterceptor(self, ['sync-fs', 'preview']);
installServiceWorkerLifecycle(self, installPreviewRouting(self));
