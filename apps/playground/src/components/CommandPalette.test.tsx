import { createRoot, createSignal } from 'solid-js';
import { renderToString } from 'solid-js/web';
import { describe, expect, it, vi } from 'vitest';
import { CommandPalette, type PaletteItem, activatePaletteItem } from './CommandPalette.tsx';

describe('CommandPalette', () => {
  it('does not read items while closed', () => {
    const items = vi.fn(() => []);
    renderToString(() =>
      CommandPalette({
        open: false,
        get items() {
          return items();
        },
        onClose: vi.fn(),
      }),
    );
    expect(items).not.toHaveBeenCalled();
  });

  it('groups in first-match order with linear section reads', () => {
    let reads = 0;
    const items = Array.from({ length: 128 }, (_, i) => ({
      id: String(i),
      label: `file-${i}.ts`,
      get section() {
        reads++;
        return `dir-${i % 64}`;
      },
      run: vi.fn(),
    }));
    const html = renderToString(() => CommandPalette({ open: true, items, onClose: vi.fn() }));
    expect(html.match(/dir-\d+|file-\d+\.ts/g)).toEqual(
      Array.from({ length: 64 }, (_, i) => [
        `dir-${i}`,
        `file-${i}.ts`,
        `file-${i + 64}.ts`,
      ]).flat(),
    );
    expect(reads).toBeLessThanOrEqual(4 * items.length);
  });

  it('concurrent-same-key fault: rechecks a disabled item at activation time', () => {
    createRoot((dispose) => {
      const [blocked, setBlocked] = createSignal(true);
      const run = vi.fn();
      const close = vi.fn();
      const item: PaletteItem = {
        id: 'tpl:real-vite',
        section: 'Templates',
        label: 'Real Vite',
        disabled: blocked,
        run,
      };

      const html = renderToString(() =>
        CommandPalette({ open: true, items: [item], onClose: close }),
      );
      expect(html).toMatch(/class="rf-palette__item"[^>]*disabled/);
      expect(activatePaletteItem(item, close)).toBe(false);
      expect(close).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();

      setBlocked(false);
      expect(activatePaletteItem(item, close)).toBe(true);
      expect(close).toHaveBeenCalledOnce();
      expect(run).toHaveBeenCalledOnce();
      dispose();
    });
  });
});
