import { FitAddon } from '@xterm/addon-fit';
import type { IDisposable, Terminal } from '@xterm/xterm';

/**
 * With scrollback, xterm keeps the cursor on its screen row when narrowing.
 * After a clear, this can push the start of a wrapped line above a nearly
 * empty screen. Borrow only blank rows below the cursor. Never move a reader.
 */
export function fitViewport(
  term: Terminal,
  tracking: number | ((width: number) => number) | undefined,
  onFontChange: () => void,
): IDisposable & { fit(): void } {
  const addon = new FitAddon();
  term.loadAddon(addon);
  let adjustedTop: number | undefined;

  function release() {
    if (adjustedTop === undefined) return;
    if (term.buffer.normal.viewportY === adjustedTop) term.scrollToBottom();
    adjustedTop = undefined;
  }

  function adjust() {
    const buffer = term.buffer.active;
    if (buffer.type !== 'normal') return;
    if (buffer.viewportY !== adjustedTop && buffer.viewportY !== buffer.baseY) {
      adjustedTop = undefined;
      return;
    }
    let top = buffer.baseY;
    const cursor = top + buffer.cursorY;
    while (top > 0 && top + term.rows - 1 > cursor && buffer.getLine(top)?.isWrapped) {
      if (buffer.getLine(top + term.rows - 1)?.translateToString(true)) break;
      top--;
    }
    if (top === buffer.baseY) release();
    else {
      adjustedTop = top;
      term.scrollToLine(top);
    }
  }

  const writes = term.onWriteParsed(() => {
    if (adjustedTop !== undefined) adjust();
  });
  const viewport = term.element?.querySelector<HTMLElement>('.xterm-viewport');
  const scrollArea = viewport?.querySelector<HTMLElement>('.xterm-scroll-area');
  // A new script can load its first subset long after the Latin font is ready.
  // xterm caches the fallback width for each glyph it has already drawn.
  const fonts = term.element?.ownerDocument.fonts;
  const loaded = (event: FontFaceSetLoadEvent) => {
    if (event.fontfaces.some((face) => term.options.fontFamily?.includes(face.family)))
      onFontChange();
  };
  fonts?.addEventListener('loadingdone', loaded);
  return {
    fit() {
      // A hidden mount would fit to 2 × 1 and clamp the cursor inside an edit.
      const mount = term.element?.parentElement;
      if (!mount?.clientWidth || !mount.clientHeight) return;
      if (term.buffer.active.type === 'normal') release();
      // xterm measures tracking in physical pixels, unlike fontSize.
      if (tracking !== undefined) {
        const spacing = typeof tracking === 'function' ? tracking(mount.clientWidth) : tracking;
        const dpr = mount.ownerDocument.defaultView?.devicePixelRatio ?? 1;
        const pixels = Math.sign(spacing) * Math.round(Math.abs(spacing) * dpr);
        if (pixels !== term.options.letterSpacing) term.options.letterSpacing = pixels;
      }
      // xterm 5.5 grows the viewport before its scroll area. A transient clamp
      // makes xterm swallow the next user scroll after restoring scrollTop.
      if (scrollArea && viewport?.scrollTop && (addon.proposeDimensions()?.rows ?? 0) > term.rows) {
        const previous = scrollArea.style.minHeight;
        scrollArea.style.minHeight = `calc(100% + ${viewport.scrollTop}px)`;
        try {
          addon.fit();
        } finally {
          scrollArea.style.minHeight = previous;
        }
      } else addon.fit();
      adjust();
    },
    dispose() {
      writes.dispose();
      fonts?.removeEventListener('loadingdone', loaded);
    },
  };
}
