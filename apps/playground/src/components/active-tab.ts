import { createEffect, onCleanup } from 'solid-js';

/** Keep the active tab in view and mark only edges with more tabs beyond them. */
export function followActiveTab(strip: HTMLElement, selection: () => string, count: () => number) {
  function edges() {
    strip.toggleAttribute('data-before', strip.scrollLeft > 1);
    strip.toggleAttribute(
      'data-after',
      strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1,
    );
  }
  function reveal() {
    strip
      .querySelector('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    edges();
  }
  createEffect(() => {
    selection();
    count();
    queueMicrotask(reveal);
  });
  const resize = new ResizeObserver(reveal);
  resize.observe(strip);
  strip.addEventListener('scroll', edges);
  onCleanup(() => {
    resize.disconnect();
    strip.removeEventListener('scroll', edges);
  });
}
