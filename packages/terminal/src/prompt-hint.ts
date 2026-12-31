import type { IDisposable, IMarker, Terminal } from '@xterm/xterm';

/** Keep host UI out of program output, selection and serialized scrollback. */
export function followPrompt(
  term: Terminal,
  hint: HTMLElement,
  prompt: string,
  empty: () => boolean,
): IDisposable {
  let marker: IMarker | undefined;
  let height = 0;
  const render = term.onRender(() => {
    const buffer = term.buffer.active;
    const row = buffer.baseY + buffer.cursorY;
    const visible =
      empty() &&
      buffer.type === 'normal' &&
      buffer.cursorX === prompt.length &&
      buffer.getLine(row)?.translateToString(true).trimEnd() === prompt.trimEnd();
    // A program can move the cursor above earlier output. Only span empty rows.
    let rows = 1;
    while (
      visible &&
      buffer.cursorY + rows < term.rows &&
      buffer.getLine(row + rows)?.translateToString(true) === ''
    )
      rows++;
    if (visible && marker?.line === row && height === rows) return;
    marker?.dispose();
    marker = undefined;
    if (!visible) return;
    marker = term.registerMarker(0);
    if (!marker) return;
    height = rows;
    term.registerDecoration({ marker, layer: 'top', height })?.onRender((slot) => {
      slot.style.pointerEvents = 'none';
      if (hint.parentElement !== slot) slot.append(hint);
    });
  });
  return {
    dispose() {
      render.dispose();
      marker?.dispose();
    },
  };
}
