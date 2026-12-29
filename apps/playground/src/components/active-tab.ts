import { createEffect, onCleanup } from 'solid-js';

/** A row of editors or a horizontally scrolling set of terminal sessions. */
export function followActiveTab(strip: HTMLElement, selection: () => string, count: () => number) {
  function edges() {
    strip.toggleAttribute('data-before', strip.scrollLeft > 1);
    strip.toggleAttribute(
      'data-after',
      strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1,
    );
  }
  function reveal() {
    // Measure without the picker, or it can keep the last tab on a second row by itself.
    strip.removeAttribute('data-rows');
    strip.removeAttribute('data-packed');
    strip.toggleAttribute('data-packed', strip.scrollHeight > strip.clientHeight);
    strip.toggleAttribute('data-rows', strip.scrollHeight > strip.clientHeight);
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
  // Font swaps change the row count without changing the strip's box.
  document.fonts.addEventListener('loadingdone', reveal);
  strip.addEventListener('scroll', edges);
  onCleanup(() => {
    resize.disconnect();
    document.fonts.removeEventListener('loadingdone', reveal);
    strip.removeEventListener('scroll', edges);
  });
}
