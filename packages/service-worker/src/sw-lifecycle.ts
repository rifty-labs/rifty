/// <reference lib="webworker" />
import { createControlPingHandler } from './control-ping.ts';
import { SW_CLAIM, SW_FRAME_VERSION, SW_ROUTING_VERSION } from './protocol.ts';

/** What the ping tells a page of preview routing, when a composition has it. */
export interface PingPreview {
  readonly previewPrefix: string;
  readonly transportErrorToken: string;
  isPreviewDocumentClient(clientId: string, url?: string): boolean | Promise<boolean>;
}

/**
 * The part every rifty SW composition has: lifecycle (install/activate/claim), the claim a page
 * asks for, and the ping (liveness, version echo for drift: ADR-0016/ADR-0040). Without preview
 * routing the PONG carries no prefix and no transport-error token.
 */
export function installServiceWorkerLifecycle(
  scope: ServiceWorkerGlobalScope,
  preview?: PingPreview,
): void {
  scope.addEventListener('install', (event: ExtendableEvent) => {
    event.waitUntil(scope.skipWaiting());
  });
  scope.addEventListener('activate', (event: ExtendableEvent) => {
    event.waitUntil(scope.clients.claim());
  });
  scope.addEventListener(
    'message',
    createControlPingHandler(
      undefined,
      preview?.previewPrefix,
      preview?.transportErrorToken,
      preview?.isPreviewDocumentClient,
    ),
  );
  scope.addEventListener('message', (event: ExtendableMessageEvent) => {
    const { type, frameVersion, routingVersion } = event.data ?? {};
    if (type !== SW_CLAIM) return;
    if (frameVersion !== SW_FRAME_VERSION || routingVersion !== SW_ROUTING_VERSION) return;
    event.waitUntil(scope.clients.claim());
  });
}
