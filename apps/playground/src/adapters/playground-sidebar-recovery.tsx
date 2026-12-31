import { Show } from 'solid-js';
import type { PaletteItem } from '../components/CommandPalette.tsx';
import { Icon } from '../components/icons.tsx';
import type { SidebarView } from '../glue/layout-store.ts';

export interface SidebarToggleAuthority {
  readonly sidebarCollapsed: () => boolean;
  readonly toggleSidebar: () => void;
  readonly view?: () => SidebarView;
}

/** One recovery action shared by the persistent affordance and command palette. */
export function createSidebarTogglePaletteItem(layout: SidebarToggleAuthority): PaletteItem {
  const git = layout.view?.() === 'scm';
  return {
    id: 'act:toggle-sidebar',
    section: 'Commands',
    label: `${layout.sidebarCollapsed() ? 'Show' : 'Hide'} ${git ? 'Git' : 'files'} panel`,
    icon: git ? 'branch' : 'folder',
    run: layout.toggleSidebar,
  };
}

export function SidebarRecoveryAffordance(props: {
  readonly collapsed: boolean;
  readonly expanded?: boolean;
  readonly onExpand: () => void;
}) {
  return (
    <Show when={props.collapsed}>
      <button
        type="button"
        class="rf-iconbtn rf-sidebar-recovery"
        aria-label="Show files panel"
        aria-expanded={!!props.expanded}
        title="Show files panel"
        onClick={props.onExpand}
      >
        <Icon name="folder" size={19} />
        <span>Files</span>
      </button>
    </Show>
  );
}
