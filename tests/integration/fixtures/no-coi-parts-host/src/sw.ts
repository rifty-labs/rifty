/// <reference lib="webworker" />
/** `./sw`'s three parts, composed by the host. */
import { installServiceWorkerLifecycle } from '@riftydev/service-worker/internal/sw-lifecycle';
import { installPreviewRouting } from '@riftydev/service-worker/internal/sw-preview';
import { installSyncFsInterceptor } from '@riftydev/service-worker/internal/sw-sync-fs';

declare const self: ServiceWorkerGlobalScope;

installSyncFsInterceptor(self);
installServiceWorkerLifecycle(self, installPreviewRouting(self));
