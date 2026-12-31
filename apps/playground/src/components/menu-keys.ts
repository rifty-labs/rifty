import type { JSX } from 'solid-js';

export const moveMenuFocus: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = (e) => {
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
  const enabled = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
  const current = enabled.findIndex((el) => el === e.target);
  const delta = e.key === 'ArrowDown' ? 1 : -1;
  e.preventDefault();
  e.stopPropagation();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? -1 : (current + delta) % enabled.length;
  enabled.at(next)?.focus();
};
