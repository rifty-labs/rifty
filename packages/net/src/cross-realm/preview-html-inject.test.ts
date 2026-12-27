import { describe, expect, it } from 'vitest';
import { PREVIEW_WS_BRIDGE_MARKER, injectPreviewWebSocketBridge } from './preview-html-inject.ts';

describe('injectPreviewWebSocketBridge (ADR-0189)', () => {
  it('head-prepends a marker-guarded bridge script carrying the preview-port remap', () => {
    const html = '<!doctype html><html><head><title>t</title></head><body>x</body></html>';
    const out = injectPreviewWebSocketBridge(html, 5173);

    const scriptAt = out.indexOf(`<script ${PREVIEW_WS_BRIDGE_MARKER}>`);
    expect(scriptAt).toBeGreaterThan(-1);
    // Before any existing head content, so it runs before framework dev clients.
    expect(scriptAt).toBeLessThan(out.indexOf('<title>'));
    expect(out).toContain('__riftyWebSocketBridgeInstalled');
    expect(out).toContain('<body>x</body>');
  });

  it('injects into documents without a <head> tag', () => {
    const html = '<html><body>plain</body></html>';
    const out = injectPreviewWebSocketBridge(html, 5173);

    expect(out).toContain(`<script ${PREVIEW_WS_BRIDGE_MARKER}>`);
    expect(out.indexOf('<script')).toBeLessThan(out.indexOf('<body>'));
  });

  it('injects into fragment-only bodies (no <html>)', () => {
    const out = injectPreviewWebSocketBridge('<p>bare</p>', 5173);

    expect(out.startsWith(`<script ${PREVIEW_WS_BRIDGE_MARKER}>`)).toBe(true);
    expect(out.endsWith('<p>bare</p>')).toBe(true);
  });

  it('leaves the doctype first where there is neither: a browser would show it in quirks mode', () => {
    const out = injectPreviewWebSocketBridge('<!-- a --><!DOCTYPE html>\n<p>bare</p>', 5173);

    expect(out.startsWith(`<!-- a --><!DOCTYPE html><script ${PREVIEW_WS_BRIDGE_MARKER}>`)).toBe(
      true,
    );
  });

  it.each([
    ["<script>document.title='<!doctype html><head>'</script><p>hey</p>", 0],
    ['<!-- <head> --><html><head><title>', '<!-- <head> --><html><head>'.length],
    ['<html><head data-x="a > b"><title>', '<html><head data-x="a > b">'.length],
    ['<header>x</header>', 0],
    [`${'<!-- a -->'.repeat(40)}<div>x</div>`, 0],
  ])('goes to the head itself, not to what looks like one: %s', (html, at) => {
    const out = injectPreviewWebSocketBridge(html, 5173);
    expect(out.startsWith(`${html.slice(0, at)}<script ${PREVIEW_WS_BRIDGE_MARKER}>`)).toBe(true);
    expect(out.endsWith(html.slice(at))).toBe(true);
  });

  it('is idempotent — marker-guarded against double injection', () => {
    const once = injectPreviewWebSocketBridge('<html><head></head><body></body></html>', 5173);
    const twice = injectPreviewWebSocketBridge(once, 5173);

    expect(twice).toBe(once);
  });

  it('handles head tags with attributes and mixed case', () => {
    const html = '<HTML><HEAD lang="en"><meta charset="utf-8"></HEAD><body></body></HTML>';
    const out = injectPreviewWebSocketBridge(html, 5173);

    const scriptAt = out.indexOf(`<script ${PREVIEW_WS_BRIDGE_MARKER}>`);
    expect(scriptAt).toBeGreaterThan(-1);
    expect(scriptAt).toBeLessThan(out.indexOf('<meta'));
  });
});
