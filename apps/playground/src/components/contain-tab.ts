import { onCleanup } from 'solid-js';

// A menu action or a changed query can remove the focused control. Give
// the action's own focus handoff priority before returning to the overlay.
export function recoverOverlayFocus(focus: () => void) {
  let frame = 0;
  function recover(event: FocusEvent) {
    if (event.relatedTarget !== null) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) focus();
    });
  }
  document.addEventListener('focusout', recover);
  onCleanup(() => {
    document.removeEventListener('focusout', recover);
    cancelAnimationFrame(frame);
  });
}

/** Keep keyboard focus in the active overlay, skipping hidden or disabled controls. */
export function containTab(event: KeyboardEvent, root: HTMLElement): void {
  if (event.key !== 'Tab' || event.defaultPrevented) return;
  const targets = Array.from(
    root.querySelectorAll<HTMLElement>(
      'button, input, textarea, select, summary, a[href], [tabindex]',
    ),
  ).filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(':disabled') &&
      el.checkVisibility({ visibilityProperty: true }),
  );
  const first = targets[0];
  const last = targets.at(-1);
  if (first && last && document.activeElement === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}
