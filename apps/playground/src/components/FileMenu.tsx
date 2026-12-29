import { type JSX, createEffect, onCleanup, onMount } from 'solid-js';
import { Portal } from 'solid-js/web';
import { clampMenuPosition } from './file-explorer-core.ts';
import { Icon } from './icons.tsx';

export function FileMenu(props: {
  anchor: { x: number; y: number; name: string; kind: 'dir' | 'file'; trigger?: HTMLButtonElement };
  onClose(): void;
  children: JSX.Element;
}) {
  onMount(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && event.key !== 'Tab') return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
      }
      props.anchor.trigger?.focus({ preventScroll: true });
      props.onClose();
    };
    document.addEventListener('keydown', dismiss, true);
    document.addEventListener('click', props.onClose);
    window.addEventListener('resize', props.onClose);
    onCleanup(() => {
      document.removeEventListener('keydown', dismiss, true);
      document.removeEventListener('click', props.onClose);
      window.removeEventListener('resize', props.onClose);
    });
  });

  function place(menu: HTMLDivElement) {
    createEffect(() => {
      const anchor = props.anchor;
      const { x, y } = clampMenuPosition({
        x: anchor.x,
        y: anchor.y,
        menuWidth: menu.offsetWidth,
        menuHeight: menu.offsetHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      });
      menu.style.left = `${x}px`;
      menu.style.top = `${y}px`;
      // A right-click leaves tree shortcuts (including paste) on the row.
      if (anchor.trigger)
        menu.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
    });
  }

  const menuKey: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = (e) => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    const enabled = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
    );
    const current = enabled.findIndex((el) => el === e.target);
    const delta = e.key === 'ArrowDown' ? 1 : -1;
    e.preventDefault();
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? -1 : (current + delta) % enabled.length;
    enabled.at(next)?.focus();
  };

  return (
    <Portal>
      <div
        ref={place}
        class="rf-rowmenu rf-explorer__context"
        role="menu"
        aria-label={`Actions for ${props.anchor.name}`}
        onKeyDown={menuKey}
        onFocusOut={(e) => {
          if (!e.currentTarget.isConnected) return;
          const trigger = props.anchor.trigger;
          if (
            trigger &&
            e.relatedTarget instanceof Node &&
            e.relatedTarget !== trigger &&
            !e.currentTarget.contains(e.relatedTarget)
          )
            props.onClose();
        }}
      >
        <div class="rf-rowmenu__target" aria-hidden="true" title={props.anchor.name}>
          <Icon name={props.anchor.kind === 'dir' ? 'folder' : 'file'} size={14} />
          <span>{props.anchor.name}</span>
        </div>
        {props.children}
      </div>
    </Portal>
  );
}
