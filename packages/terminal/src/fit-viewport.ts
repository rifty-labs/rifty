import { FitAddon } from '@xterm/addon-fit';
import type { IDisposable, Terminal } from '@xterm/xterm';

/**
 * With scrollback, xterm keeps the cursor on its screen row when narrowing.
 * After a clear, this can push the start of a wrapped line above a nearly
 * empty screen. Borrow only blank rows below the cursor. Never move a reader.
 */
export function fitViewport(term: Terminal): IDisposable & { fit(): void } {
  const addon = new FitAddon();
  term.loadAddon(addon);
  const spacing = term.options.letterSpacing ?? 0;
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
  return {
    fit() {
      if (term.buffer.active.type === 'normal') release();
      // xterm measures tracking in physical pixels, unlike fontSize.
      if (spacing) {
        const dpr = term.element?.ownerDocument.defaultView?.devicePixelRatio ?? 1;
        term.options.letterSpacing = Math.sign(spacing) * Math.round(Math.abs(spacing) * dpr);
      }
      addon.fit();
      adjust();
    },
    dispose: () => writes.dispose(),
  };
}
