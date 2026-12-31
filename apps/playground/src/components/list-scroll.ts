import { onCleanup, onMount } from 'solid-js';

/** The result list may change size when filtering, resizing or loading local fonts. */
export function trackListScroll(list: HTMLElement) {
  onMount(() => {
    function measure() {
      list.toggleAttribute('data-more', list.scrollTop + list.clientHeight < list.scrollHeight - 1);
      list.toggleAttribute('data-scrolled', list.scrollTop > 1);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    if (list.firstElementChild) observer.observe(list.firstElementChild);
    list.addEventListener('scroll', measure);
    onCleanup(() => {
      list.removeEventListener('scroll', measure);
      observer.disconnect();
    });
  });
}
