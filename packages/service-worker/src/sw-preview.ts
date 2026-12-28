/// <reference lib="webworker" />
/**
 * Preview routing, net's part of a Service Worker composition (`./internal/sw-preview`): the
 * `/preview/<port>/*` interceptor with the prefix the SW's URL names and this instance's
 * transport-error token. What it returns is the lifecycle's ping argument.
 */
import { createPreviewInterceptor } from './preview-bridge.ts';
import { previewPrefixFromServiceWorkerUrl } from './preview-configuration.ts';
import { createTransportErrorToken } from './protocol.ts';
import type { PingPreview } from './sw-lifecycle.ts';

export function installPreviewRouting(scope: ServiceWorkerGlobalScope): PingPreview {
  const previewPrefix = previewPrefixFromServiceWorkerUrl(scope.location.href);
  // Per-SW-instance nonce (regenerated on SW idle-thread restart; page probes refresh via SW_PING on mismatch).
  const transportErrorToken = createTransportErrorToken();
  const preview = createPreviewInterceptor(scope, { previewPrefix, transportErrorToken });
  return {
    previewPrefix,
    transportErrorToken,
    isPreviewDocumentClient: preview.isPreviewDocumentClient,
  };
}
