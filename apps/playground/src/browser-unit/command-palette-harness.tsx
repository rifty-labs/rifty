import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { CommandPalette, type PaletteItem } from '../components/CommandPalette.tsx';
import '../styles/theme.css';

export function mountPalette(root: HTMLElement) {
  const [open, setOpen] = createSignal(false);
  const [items, setItems] = createSignal<readonly PaletteItem[]>([]);
  const [blocked, setBlocked] = createSignal(false);
  const dispose = render(
    () => <CommandPalette open={open()} items={items()} onClose={() => setOpen(false)} />,
    root,
  );
  return { setOpen, setItems, blocked, setBlocked, dispose };
}
