import { type JSX, Show, createEffect } from 'solid-js';
import { EditorSwitcher } from '../components/EditorTabs.tsx';
import { Splitter } from '../components/Splitter.tsx';
import { containTab } from '../components/contain-tab.ts';
import type { EditorTabState } from '../components/editor-tab-state.ts';
import { Icon } from '../components/icons.tsx';
import { LAYOUT_BOUNDS, LAYOUT_DEFAULTS, type SidebarView } from '../glue/layout-store.ts';
import { SidebarRecoveryAffordance } from './playground-sidebar-recovery.tsx';
import type { PlaygroundSelectableSidebarView } from './playground-sidebar-view.ts';
import type { LayoutController } from './useLayout.ts';

export function TerminalToggle(props: { layout: LayoutController }) {
  const { mode } = props.layout;
  const label = () => (mode() === 'terminal' ? 'Restore terminal layout' : 'Maximize terminal');
  return (
    <button
      type="button"
      class="rf-iconbtn rf-pane-toggle"
      title={label()}
      aria-label={label()}
      onClick={() => props.layout.toggleFocus('terminal')}
    >
      <Icon name={mode() === 'terminal' ? 'restore' : 'maximize'} size={16} />
    </button>
  );
}

export function WorkspaceViews(props: {
  layout: LayoutController;
  hasPreview: boolean;
  tabs?: EditorTabState;
  focusEditor(): void;
}) {
  const { mode, geometry } = props.layout;
  const offerSplit = () =>
    geometry().splitWithRail || geometry().canSplit || geometry().optionalSplit;
  const maximize = () => geometry().canSplit && !geometry().chat;
  const view = () => (mode() === 'work' ? 'editor' : mode());
  const editorLabel = () => (maximize() ? 'Maximize editor' : 'Show editor');
  const previewLabel = () => (maximize() ? 'Maximize preview' : 'Show preview');
  const splitLabel = () =>
    maximize() && mode() !== 'split' ? `Restore ${mode()} layout` : 'Split editor and preview';

  function switchTo(next: 'editor' | 'split' | 'preview', event: MouseEvent) {
    if (view() !== next) props.layout.showView(next === 'editor' && !maximize() ? 'work' : next);
    // Keep keyboard navigation in the view switcher.
    if (!event.detail) return;
    if (next === 'preview') document.getElementById('rf-preview')?.focus({ preventScroll: true });
    else props.focusEditor();
  }

  return (
    <Show when={props.hasPreview && mode() !== 'terminal'}>
      <fieldset class="rf-views" aria-label="Workspace view" data-split={offerSplit() || undefined}>
        <button
          type="button"
          aria-label={editorLabel()}
          title={editorLabel()}
          aria-pressed={view() === 'editor'}
          onClick={(event) => switchTo('editor', event)}
        >
          <span>Editor</span>
        </button>
        <Show when={offerSplit()}>
          <button
            type="button"
            aria-label={splitLabel()}
            title={
              geometry().splitWithRail && !geometry().temporaryRail
                ? 'Temporarily hide the sidebar to show both panes'
                : splitLabel()
            }
            aria-pressed={view() === 'split'}
            onClick={(event) => switchTo('split', event)}
          >
            <span>Split</span>
          </button>
        </Show>
        <button
          type="button"
          aria-label={previewLabel()}
          aria-controls="rf-preview"
          title={previewLabel()}
          aria-pressed={view() === 'preview'}
          onClick={(event) => switchTo('preview', event)}
        >
          <span>Preview</span>
        </button>
      </fieldset>
      <Show when={props.layout.narrowSplit() && props.tabs}>
        {(tabs) => (
          <EditorSwitcher
            tabs={tabs().tabs()}
            activeId={tabs().activeId()}
            onSelect={(id) => tabs().select(id)}
          />
        )}
      </Show>
    </Show>
  );
}

export function WorkspaceNavigation(props: {
  select(view: PlaygroundSelectableSidebarView): void;
  drawer?: SidebarView;
}) {
  return (
    <nav class="rf-rail" aria-label="Workspace">
      <SidebarRecoveryAffordance
        collapsed={true}
        expanded={props.drawer === 'explorer'}
        onExpand={() => props.select('explorer')}
      />
      <button
        type="button"
        class="rf-iconbtn rf-git-recovery"
        aria-label="Show Git panel"
        aria-expanded={props.drawer === 'scm'}
        title="Show Git panel"
        onClick={() => props.select('scm')}
      >
        <Icon name="branch" size={19} />
      </button>
    </nav>
  );
}

export function PlaygroundWorkspace(props: {
  layout: LayoutController;
  hasPreview: boolean;
  hasChat: boolean;
  selectSidebarView(view: PlaygroundSelectableSidebarView): void;
  sidebar: JSX.Element;
  editor: JSX.Element;
  preview: JSX.Element;
  terminal: JSX.Element;
  chat: JSX.Element;
}) {
  const layout = props.layout;
  const sizes = layout.geometry;
  let sidebar!: HTMLElement;
  let shell!: HTMLDivElement;
  const drawerOpen = () => layout.compact() && layout.drawer();

  createEffect((previous: SidebarView | undefined) => {
    const current = drawerOpen() ? layout.view() : undefined;
    if (current !== previous)
      queueMicrotask(() => {
        if (current) sidebar.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
        else if (
          sidebar.contains(document.activeElement) ||
          document.activeElement === document.body
        ) {
          const toggle = previous === 'scm' ? '.rf-git-recovery' : '.rf-sidebar-recovery';
          shell
            .closest('.rf-app')
            ?.querySelector<HTMLElement>(`${toggle}, .rf-sidebar [aria-selected="true"]`)
            ?.focus();
        }
      });
    return current;
  });

  function drawerKey(e: KeyboardEvent) {
    if (!drawerOpen() || e.defaultPrevented) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      layout.closeDrawer();
    }
    containTab(e, sidebar);
  }

  return (
    <div
      class="rf-shell"
      ref={(el) => {
        shell = el;
        layout.observe(el);
      }}
      data-sidebar={layout.sidebarCollapsed() ? 'collapsed' : 'open'}
      data-compact={layout.compact()}
      data-chat={props.hasChat ? 'open' : 'closed'}
      style={{
        '--rf-sidebar-w': `${sizes().side}px`,
        '--rf-preview-w': `${sizes().preview}px`,
        '--rf-console-h': `${sizes().bottom}px`,
        '--rf-chat-w': `${sizes().chat}px`,
      }}
    >
      <Show when={layout.sidebarCollapsed() && !layout.headerTools()}>
        <WorkspaceNavigation select={props.selectSidebarView} />
      </Show>
      <Show when={drawerOpen()}>
        <button
          type="button"
          tabIndex={-1}
          class="rf-drawer-backdrop"
          aria-label="Dismiss sidebar"
          onClick={layout.closeDrawer}
        />
      </Show>
      <aside ref={sidebar} class="rf-sidebar rf-card" onKeyDown={drawerKey}>
        <div class="rf-sidebar__nav" role="tablist" aria-label="Sidebar views">
          <button
            type="button"
            role="tab"
            class="rf-sidebar__tab"
            aria-selected={layout.view() !== 'scm'}
            onClick={() => props.selectSidebarView('explorer')}
          >
            Files
          </button>
          <button
            type="button"
            role="tab"
            class="rf-sidebar__tab"
            aria-label="GIT"
            aria-selected={layout.view() === 'scm'}
            onClick={() => props.selectSidebarView('scm')}
          >
            Git
          </button>
          <button
            type="button"
            class="rf-iconbtn"
            aria-label={layout.view() === 'scm' ? 'Hide Git panel' : 'Hide files panel'}
            title={layout.view() === 'scm' ? 'Hide Git panel' : 'Hide files panel'}
            onClick={layout.toggleSidebar}
          >
            <Icon name={layout.compact() ? 'x' : 'sidebar'} size={16} />
          </button>
        </div>
        {props.sidebar}
      </aside>
      <Show when={!layout.compact() && !layout.sidebarCollapsed()}>
        <Splitter
          orientation="vertical"
          value={sizes().side}
          min={LAYOUT_BOUNDS.sidebarW[0]}
          max={sizes().maxSidebar}
          defaultValue={LAYOUT_DEFAULTS.sidebarW}
          ariaLabel="Resize sidebar"
          onInput={layout.setSidebarW}
          onCommit={layout.persist}
          onReset={layout.resetSidebarW}
        />
      </Show>
      <main
        class="rf-editorarea"
        data-preview={props.hasPreview ? 'on' : 'off'}
        data-surface={layout.mode()}
      >
        <div class="rf-main" data-console={layout.consoleCollapsed() ? 'collapsed' : 'open'}>
          <div class="rf-editorslot">{props.editor}</div>
          <Splitter
            orientation="horizontal"
            value={sizes().bottom}
            min={LAYOUT_BOUNDS.consoleH[0]}
            max={sizes().maxConsole}
            defaultValue={sizes().defaultConsole}
            dir={-1}
            ariaLabel="Resize console"
            onInput={layout.setConsoleH}
            onCommit={layout.persist}
            onReset={layout.resetConsoleH}
          />
          {props.terminal}
        </div>
        <Show when={props.hasPreview}>
          <Splitter
            orientation="vertical"
            value={sizes().preview}
            min={LAYOUT_BOUNDS.previewW[0]}
            max={sizes().maxPreview}
            defaultValue={LAYOUT_DEFAULTS.previewW}
            dir={-1}
            ariaLabel="Resize preview"
            onInput={layout.setPreviewW}
            onCommit={layout.persist}
            onReset={layout.resetPreviewW}
          />
          {props.preview}
        </Show>
      </main>
      {props.chat}
    </div>
  );
}
