import { type Accessor, createEffect, createMemo } from 'solid-js';

/** New rows replace every shown one: a field focused among them gets its focus and caret back. */
export function keepTyping<T>(
  field: () => HTMLInputElement | undefined,
  source: Accessor<T>,
): { readonly rows: Accessor<T>; readonly redrawing: () => boolean } {
  let caret: readonly [start: number | null, end: number | null] | null = null;
  const rows = createMemo(() => {
    const next = source();
    const el = field();
    if (el && document.activeElement === el) caret = [el.selectionStart, el.selectionEnd];
    return next;
  });
  // Runs once the new rows are drawn.
  createEffect(() => {
    rows();
    if (!caret) return;
    const [start, end] = caret;
    caret = null;
    field()?.focus({ preventScroll: true });
    field()?.setSelectionRange(start, end);
  });
  return { rows, redrawing: () => caret !== null };
}
