import type { IDisposable, IMarker, Terminal } from '@xterm/xterm';

/** Keep host UI out of program output, selection and serialized scrollback. */
export function followPrompt(
  term: Terminal,
  hint: HTMLElement,
  prompt: string,
  empty: () => boolean,
): IDisposable {
  let marker: IMarker | undefined;
  const render = term.onRender(() => {
    const buffer = term.buffer.active;
    const row = buffer.baseY + buffer.cursorY;
    const visible =
      empty() &&
      buffer.type === 'normal' &&
      buffer.cursorX === prompt.length &&
      buffer.getLine(row)?.translateToString(true).trimEnd() === prompt.trimEnd();
    if (visible && marker?.line === row) return;
    marker?.dispose();
    marker = undefined;
    if (!visible) return;
    marker = term.registerMarker(0);
    if (!marker) return;
    term.registerDecoration({ marker, x: prompt.length + 1 })?.onRender((slot) => {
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
