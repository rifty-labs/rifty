/**
 * Generic preview-frame WebSocket bridge injection (ADR-0189).
 *
 * Every `text/html` response crossing the preview-port bridge gets the
 * self-contained `window.WebSocket` patch head-prepended, so ANY dev tool's
 * stock WS client (vite HMR, webpack HMR, socket.io) reaches the guest server
 * — no per-tool plugin. The script remaps loopback/current-origin WS URLs to
 * the guest port. Behind it, the page's own address (ADR-0690).
 */

import { webSocketBridgeClientScript } from '../ws/browser-client-script.ts';
import { previewAddressClientScript } from './preview-address-script.ts';

/** Idempotence marker attribute on the injected script tag. */
export const PREVIEW_WS_BRIDGE_MARKER = 'data-rifty-ws-bridge';

/** All a preview page runs before its own scripts. */
function previewPageScript(port: number, previewPrefix: string | undefined): string {
  const webSocket = webSocketBridgeClientScript({
    previewPort: port,
    previewPrefix,
    // Observability hooks (window flags + CustomEvents) for e2e/self-tests.
    instrumentation: {
      eventPrefix: 'rifty:ws',
      openFlag: '__riftyWsBridgeOpen',
      lastMessageFlag: '__riftyWsBridgeLastMessage',
    },
  });
  return `${webSocket}\n${previewAddressClientScript(port, previewPrefix)}`;
}

/**
 * Head-prepend the bridge script into an HTML document (buffered v1 — no
 * streaming rewrite, ADR-0189). Marker-guarded: an already-injected document
 * is returned unchanged. Falls back to after-`<html>` / document-prefix when
 * the tag is absent — the patch must land before any framework client script.
 */
export function injectPreviewWebSocketBridge(
  html: string,
  port: number,
  previewPrefix?: string,
): string {
  if (html.includes(PREVIEW_WS_BRIDGE_MARKER)) return html;
  const tag = `<script ${PREVIEW_WS_BRIDGE_MARKER}>${previewPageScript(port, previewPrefix)}</script>`;
  const headOpen = /<head\b[^>]*>/i.exec(html);
  if (headOpen) {
    const at = headOpen.index + headOpen[0].length;
    return `${html.slice(0, at)}${tag}${html.slice(at)}`;
  }
  const htmlOpen = /<html\b[^>]*>/i.exec(html);
  if (htmlOpen) {
    const at = htmlOpen.index + htmlOpen[0].length;
    return `${html.slice(0, at)}${tag}${html.slice(at)}`;
  }
  return `${tag}${html}`;
}
