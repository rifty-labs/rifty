import { type JSX, Show, createEffect } from 'solid-js';
import { Splitter } from '../components/Splitter.tsx';
import { containTab } from '../components/contain-tab.ts';
import { Icon } from '../components/icons.tsx';
import { LAYOUT_BOUNDS, LAYOUT_DEFAULTS } from '../glue/layout-store.ts';
import { SidebarRecoveryAffordance } from './playground-sidebar-recovery.tsx';
import type { PlaygroundSelectableSidebarView } from './playground-sidebar-view.ts';
import type { LayoutController } from './useLayout.ts';

export function PaneToggle(props: {
  layout: LayoutController;
  pane: 'preview' | 'editor' | 'terminal';
}) {
  const { mode, geometry } = props.layout;
  if (props.pane === 'terminal') {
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
  const offerSplit = () => geometry().splitWithRail || geometry().canSplit;
  const maximize = () => geometry().canSplit && !geometry().chat;
  const view = () => (mode() === 'work' ? 'editor' : mode());
  const editorLabel = () => (maximize() ? 'Maximize editor' : 'Show editor');
  const previewLabel = () => (maximize() ? 'Maximize preview' : 'Show preview');
  const splitLabel = () =>
    maximize() && mode() !== 'split' ? `Restore ${mode()} layout` : 'Split editor and preview';

  function switchTo(next: 'editor' | 'split' | 'preview', trigger: HTMLButtonElement) {
    if (view() === next) return;
    const area = trigger.closest('.rf-editorarea');
    props.layout.showView(next === 'editor' && !maximize() ? 'work' : next);
    area
      ?.querySelector<HTMLButtonElement>('.rf-views [aria-pressed=true]')
      ?.focus({ preventScroll: true });
  }

  // Keep the switch against the workspace's right edge in every view.
  return (
    <Show when={props.pane === (view() === 'editor' ? 'editor' : 'preview')}>
      <fieldset class="rf-views" aria-label="Workspace view" data-split={offerSplit() || undefined}>
        <button
          type="button"
          aria-label={editorLabel()}
          title={editorLabel()}
          aria-pressed={view() === 'editor'}
          onClick={(e) => switchTo('editor', e.currentTarget)}
        >
          <Icon name="code" size={15} />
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
            onClick={(e) => switchTo('split', e.currentTarget)}
          >
            <span>Split</span>
          </button>
        </Show>
        <button
          type="button"
          aria-label={previewLabel()}
          title={previewLabel()}
          aria-pressed={view() === 'preview'}
          onClick={(e) => switchTo('preview', e.currentTarget)}
        >
          <Icon name="browser" size={15} />
          <span>Preview</span>
        </button>
      </fieldset>
    </Show>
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

  createEffect((wasOpen: boolean) => {
    const open = drawerOpen();
    if (open !== wasOpen)
      queueMicrotask(() => {
        if (open) sidebar.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
        else if (
          sidebar.contains(document.activeElement) ||
          document.activeElement === document.body
        )
          shell
            .querySelector<HTMLElement>('.rf-sidebar-recovery, .rf-sidebar [aria-selected="true"]')
            ?.focus();
      });
    return open;
  }, false);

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
      <Show when={layout.sidebarCollapsed()}>
        <nav class="rf-rail" aria-label="Workspace">
          <SidebarRecoveryAffordance
            collapsed={true}
            onExpand={() => props.selectSidebarView('explorer')}
          />
          <button
            type="button"
            class="rf-iconbtn"
            aria-label="Show Git panel"
            title="Show Git panel"
            onClick={() => props.selectSidebarView('scm')}
          >
            <Icon name="branch" size={19} />
          </button>
        </nav>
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
