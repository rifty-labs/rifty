/**
 * Generic preview-frame WebSocket bridge injection (ADR-0189).
 *
 * Every `text/html` response crossing the preview-port bridge gets the
 * self-contained `window.WebSocket` patch head-prepended, so ANY dev tool's
 * stock WS client (vite HMR, webpack HMR, socket.io) reaches the guest server
 * — no per-tool plugin. The script remaps loopback/current-origin WS URLs to
 * the guest port derived from the iframe's configured preview prefix.
 */

import { DEFAULT_PREVIEW_PREFIX, normalizePreviewPrefix } from '@riftydev/io';
import { webSocketBridgeClientScript } from '../ws/browser-client-script.ts';

/** Idempotence marker attribute on the injected script tag. */
export const PREVIEW_WS_BRIDGE_MARKER = 'data-rifty-ws-bridge';

export function bridgeScriptTag(previewPrefix: string): string {
  const script = webSocketBridgeClientScript({
    previewPortFromPath: true,
    previewPrefix,
    // Observability hooks (window flags + CustomEvents) for e2e/self-tests.
    instrumentation: {
      eventPrefix: 'rifty:ws',
      openFlag: '__riftyWsBridgeOpen',
      lastMessageFlag: '__riftyWsBridgeLastMessage',
    },
  });
  return `<script ${PREVIEW_WS_BRIDGE_MARKER}>${script}</script>`;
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
  previewPrefix: string = DEFAULT_PREVIEW_PREFIX,
): string {
  const script = bridgeScriptTag(normalizePreviewPrefix(previewPrefix));
  const at = bridgeScriptPlace(html);
  return at === null ? html : `${html.slice(0, at)}${script}${html.slice(at)}`;
}
