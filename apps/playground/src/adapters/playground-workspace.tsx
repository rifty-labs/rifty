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
  const active = () => props.layout.mode() === props.pane;
  const single = () => props.pane !== 'terminal' && !props.layout.geometry().canSplit;
  const label = () =>
    single()
      ? props.pane === 'preview'
        ? 'Show editor'
        : 'Show preview'
      : active()
        ? `Restore ${props.pane} layout`
        : `Maximize ${props.pane}`;
  return (
    <>
      <Show when={single() && props.layout.geometry().splitWithRail}>
        <button
          type="button"
          class="rf-iconbtn rf-pane-toggle rf-split"
          title="Collapse the sidebar to show editor and preview together"
          aria-label="Split editor and preview"
          onClick={props.layout.splitWithRail}
        >
          <Icon name="columns" size={16} /> Split
        </button>
      </Show>
      <button
        type="button"
        class="rf-iconbtn rf-pane-toggle"
        data-switch={single()}
        title={label()}
        aria-label={label()}
        onClick={() => props.layout.toggleFocus(single() ? 'preview' : props.pane)}
      >
        <Icon
          name={
            single()
              ? props.pane === 'preview'
                ? 'code'
                : 'browser'
              : active()
                ? 'restore'
                : 'maximize'
          }
          size={16}
        />
        <Show when={single()}>{props.pane === 'preview' ? 'Editor' : 'Preview'}</Show>
      </button>
    </>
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
