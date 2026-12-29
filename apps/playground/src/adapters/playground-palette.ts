import type { PaletteItem } from '../components/CommandPalette.tsx';
import { projectFileName } from '../glue/download.ts';
import { PRESETS } from '../presets.ts';
import type { LayoutController } from './useLayout.ts';

export function previewAction(layout: LayoutController, hasPreview: () => boolean): PaletteItem {
  const restore = layout.mode() === 'preview';
  return {
    id: 'act:preview',
    section: 'Commands',
    label: restore
      ? 'Restore layout'
      : layout.geometry().canSplit
        ? 'Maximize preview'
        : 'Show preview',
    icon: restore ? 'restore' : 'browser',
    keyword: 'preview',
    disabled: () => !hasPreview(),
    run: () => layout.toggleFocus('preview'),
  };
}

export function projectFileItems(
  paths: readonly string[],
  open: ReadonlySet<string>,
  openFile: (path: string) => void,
): PaletteItem[] {
  const ordered = [
    ...paths.filter((path) => open.has(path)),
    ...paths.filter((path) => !open.has(path)),
  ];
  return ordered.map((path) => ({
    id: `file:${path}`,
    section: 'Files',
    label: projectFileName(path),
    hint: path,
    icon: 'file',
    run: () => openFile(path),
  }));
}

export function starterItems(
  glyphFor: (id: string) => { text: string; color: string },
  disabled: () => boolean,
  pick: (id: string) => void,
): PaletteItem[] {
  return PRESETS.filter((preset) => !preset.hidden).map((preset) => ({
    id: `preset:${preset.id}`,
    section: 'Starters',
    label: preset.label,
    hint: preset.blurb,
    glyph: glyphFor(preset.id),
    setup: preset.setup,
    disabled,
    run: () => pick(preset.id),
  }));
}
