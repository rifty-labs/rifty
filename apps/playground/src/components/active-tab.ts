import { createEffect, onCleanup } from 'solid-js';

export function adjacentTab(key: string, index: number, count: number) {
  switch (key) {
    case 'ArrowRight':
      return (index + 1) % count;
    case 'ArrowLeft':
      return (index + count - 1) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
  }
}

/** Keep whole tabs visible. A picker reaches the other rows. */
export function followActiveTab(strip: HTMLElement, selection: () => string, count: () => number) {
  function reveal() {
    // Measure without the picker, or it can keep the last tab on a second row by itself.
    strip.removeAttribute('data-rows');
    strip.removeAttribute('data-compact');
    strip.toggleAttribute('data-compact', strip.scrollHeight > strip.clientHeight);
    strip.toggleAttribute('data-rows', strip.scrollHeight > strip.clientHeight);
    strip
      .querySelector('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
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
  onCleanup(() => {
    resize.disconnect();
    document.fonts.removeEventListener('loadingdone', reveal);
  });
}
