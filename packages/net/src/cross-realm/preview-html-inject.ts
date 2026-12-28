/**
 * Generic preview-frame WebSocket bridge injection (ADR-0189).
 *
 * Every HTML document a tab or a frame opens through the preview-port bridge gets the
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
export function bridgeScriptTag(port: number, previewPrefix?: string): string {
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
  return `<script ${PREVIEW_WS_BRIDGE_MARKER}>${webSocket}\n${previewAddressClientScript(port, previewPrefix)}</script>`;
}

// A comment has one end to try: with `[^]*?` a row of them takes 2^n steps.
const BETWEEN = String.raw`(?:\s|<!--(?:(?!-->)[^])*-->|<\?[^>]*>)*`;
const tag = (name: string): string => String.raw`<${name}(?:\s(?:"[^"]*"|'[^']*'|[^>"'])*)?>`;
/** What may stand before a document's content, in its one order. */
const START = new RegExp(
  `^(?:${BETWEEN}<!doctype\\b[^>]*>)?(?:${BETWEEN}${tag('html')})?(?:${BETWEEN}${tag('head')})?`,
  'i',
);

/**
 * Where the script goes: first in the head (ADR-0189), before any framework client script; after `<html>`
 * or the doctype where there is no head, else first of all. `null`: the document has it.
 */
export function bridgeScriptPlace(html: string): number | null {
  return html.includes(PREVIEW_WS_BRIDGE_MARKER) ? null : (START.exec(html)?.[0].length ?? 0);
}

export function injectPreviewWebSocketBridge(
  html: string,
  port: number,
  previewPrefix?: string,
): string {
  const script = bridgeScriptTag(port, previewPrefix);
  const at = bridgeScriptPlace(html);
  return at === null ? html : `${html.slice(0, at)}${script}${html.slice(at)}`;
}
