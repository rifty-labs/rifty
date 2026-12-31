import { ARCHIVE_SECTION, type PaletteItem } from '../components/CommandPalette.tsx';
import { starterGroups } from '../components/StartersTab.tsx';
import { projectFileName } from '../glue/download.ts';
import { scratchDisplayName, starterAction } from '../glue/project-display-name.ts';
import type { ActiveId, Project, Scratch } from '../glue/project-index.ts';
import { PRESETS } from '../presets.ts';
import type { LayoutController } from './useLayout.ts';

export function panelItems(
  disabled: () => boolean,
  createTerminal: () => void,
  chatOpen: boolean,
  toggleChat: () => void,
): PaletteItem[] {
  return [
    {
      id: 'act:new-terminal',
      section: 'Commands',
      label: 'New terminal',
      icon: 'terminal',
      disabled,
      run: createTerminal,
    },
    {
      id: 'act:chat',
      section: 'Commands',
      label: chatOpen ? 'Close chat' : 'Open chat',
      icon: 'chat',
      disabled,
      run: toggleChat,
    },
  ];
}

export function previewAction(layout: LayoutController, hasPreview: () => boolean): PaletteItem {
  const restore = !layout.chatOverlay() && layout.mode() === 'preview';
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
  scratch: Scratch | null,
  editing: boolean,
  disabled: () => boolean,
  pick: (id: string) => void,
): PaletteItem[] {
  return starterGroups(PRESETS.filter((p) => !p.hidden)).flatMap((group) =>
    group.items.map((preset) => ({
      id: `preset:${preset.id}`,
      section: `${group.label} starters`,
      enter: starterAction(preset.id, scratch, editing),
      sectionNote: group.note,
      label: preset.label,
      hint: preset.blurb,
      keyword: preset.id,
      starter: preset,
      disabled,
      run: () => pick(preset.id),
    })),
  );
}

export function projectChooserItem(open: () => void): PaletteItem {
  return {
    id: 'act:open-project',
    section: 'Commands',
    label: 'Open project…',
    hint: 'Saved projects and starters',
    icon: 'folder-open',
    run: open,
  };
}

export function projectItems(
  projects: readonly Project[],
  scratch: Scratch | null,
  activeId: ActiveId,
  glyphFor: (id: string) => { label: string; text: string; color: string; port: number },
  disabled: () => boolean,
  select: (id: ActiveId) => void,
): PaletteItem[] {
  const saved: PaletteItem[] = projects.map((project) => {
    const glyph = glyphFor(project.starter);
    return {
      id: `project:${project.id}`,
      section: 'Projects',
      label: project.name,
      currentProject: activeId === project.id,
      enter: activeId === project.id ? 'Return to editor' : 'Open project',
      hint: glyph.port ? `${glyph.label} · Port ${glyph.port}` : glyph.label,
      keyword: 'saved project',
      glyph,
      disabled,
      run: () => select(project.id),
    };
  });
  if (scratch) {
    const glyph = glyphFor(scratch.starter);
    saved.unshift({
      id: 'project:scratch',
      section: 'Projects',
      label: scratchDisplayName(glyph.label),
      currentProject: activeId === 'scratch',
      enter: activeId === 'scratch' ? 'Return to editor' : 'Open scratch',
      hint: 'Scratch',
      glyph,
      disabled,
      run: () => select('scratch'),
    });
  }
  return saved;
}

export function archiveItems(
  blocked: (action: 'import' | 'export') => string | undefined,
  exportArchive: () => Promise<void>,
  chooseArchive: () => void,
): PaletteItem[] {
  return [
    {
      id: 'act:export-workspace',
      section: ARCHIVE_SECTION,
      sectionNote: '.rifty.json',
      label: 'Export archive',
      keyword: 'download workspace archive',
      get description() {
        return blocked('export') ?? 'Download this workspace';
      },
      icon: 'file-arrow-down',
      enter: 'Export archive',
      disabled: () => !!blocked('export'),
      run: () => void exportArchive(),
    },
    {
      id: 'act:import-workspace',
      section: ARCHIVE_SECTION,
      sectionNote: '.rifty.json',
      label: 'Import workspace archive',
      get description() {
        return blocked('import') ?? 'Replace workspace files';
      },
      icon: 'folder-open',
      disabled: () => !!blocked('import'),
      run: chooseArchive,
    },
  ];
}
