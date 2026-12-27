import { type Accessor, createEffect, createMemo, untrack } from 'solid-js';

/**
 * New rows replace every shown one: a field focused among them gets its focus and caret back.
 * `gone`: the rows came without the field.
 */
export function keepTyping<T>(
  field: () => HTMLInputElement | undefined,
  source: Accessor<T>,
  gone: () => void,
): { readonly rows: Accessor<T>; readonly redrawing: () => boolean } {
  let caret: Parameters<HTMLInputElement['setSelectionRange']> | null = null;
  const rows = createMemo(() => {
    const next = source();
    const el = field();
    if (el && document.activeElement === el)
      caret = [el.selectionStart, el.selectionEnd, el.selectionDirection ?? undefined];
    return next;
  });
  // Runs once the new rows are drawn.
  createEffect(() => {
    rows();
    const before = caret;
    caret = null;
    const el = field();
    if (!el?.isConnected) untrack(gone);
    else if (before) {
      el.focus({ preventScroll: true });
      el.setSelectionRange(...before);
    }
  });
  return { rows, redrawing: () => caret !== null };
}
