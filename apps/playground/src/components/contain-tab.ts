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
