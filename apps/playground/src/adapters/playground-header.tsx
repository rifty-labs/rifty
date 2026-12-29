import { type JSX, Show } from 'solid-js';
import { COMMAND_SEARCH } from '../components/CommandPalette.tsx';
import { PreviewTabAction } from '../components/EditorTabs.tsx';
import { ProjectSwitcherChip } from '../components/ProjectSwitcherChip.tsx';
import { RepositoryLink, resolveRepositoryUrl } from '../components/RepositoryLink.tsx';
import { Icon } from '../components/icons.tsx';
import type { SidebarView } from '../glue/layout-store.ts';
import type { PlaygroundSelectableSidebarView } from './playground-sidebar-view.ts';
import { WorkspaceNavigation } from './playground-workspace.tsx';

export function PlaygroundHeader(props: {
  name: string;
  dirty: boolean;
  onSaveScratch?: () => void;
  saveDisabled: boolean;
  sessionOnly: boolean;
  hasProject: boolean;
  views?: JSX.Element;
  launcherOpen: boolean;
  status: string;
  port?: number;
  drawer?: SidebarView;
  onSelectSidebar?(view: PlaygroundSelectableSidebarView): void;
  onOpenPreviewTab?(): void;
  state: 'stopped' | 'starting' | 'running' | 'switching';
  detail: string;
  chatOpen: boolean;
  showRun: boolean;
  showStop: boolean;
  runDisabled: boolean;
  onRun(): void;
  onStop(): void;
  onOpen(): void;
  onSearch(): void;
  onToggleChat(): void;
  onShare(): void;
}) {
  const projectControl = () => (
    <>
      <Show when={props.showStop}>
        <button
          type="button"
          class="rf-btn rf-stop"
          aria-label="Stop project process"
          title="Stop project"
          onClick={props.onStop}
        >
          <Icon name="stop" size={16} />
          <span>
            Stop<span> project</span>
          </span>
        </button>
      </Show>
      <Show when={props.showRun}>
        <button
          type="button"
          class="rf-btn rf-run"
          aria-label="Run again"
          title="Run this project again"
          disabled={props.runDisabled}
          onClick={props.onRun}
        >
          <Icon name="play" size={15} />
          <span>Run again</span>
        </button>
      </Show>
    </>
  );

  return (
    <header class="rf-header rf-card" data-tools={!!props.onSelectSidebar}>
      <div class="rf-header__project">
        <span class="rf-brand" aria-hidden={props.launcherOpen && !props.hasProject}>
          <span class="rf-brand__mark" aria-hidden="true" />
          <strong class="rf-wordmark">rifty</strong>
        </span>
        <span class="rf-header__slash" aria-hidden="true">
          /
        </span>
        <div class="rf-current-project">
          <ProjectSwitcherChip name={props.name} dirty={props.dirty} onOpen={props.onOpen} />
          <Show when={props.dirty && props.onSaveScratch}>
            <button
              type="button"
              class="rf-project-save"
              aria-label="Save scratch project"
              title={
                props.sessionOnly
                  ? 'Save as a project for this session only'
                  : 'Save as a project in this browser'
              }
              disabled={props.saveDisabled}
              onClick={() => props.onSaveScratch?.()}
            >
              Save<span> project</span>
            </button>
          </Show>
        </div>
        <span class="rf-livepill" data-state={props.state} title={props.detail}>
          <Show
            when={props.status === 'COMPLETED'}
            fallback={<span class="rf-livepill__dot" aria-hidden="true" />}
          >
            <Icon name="circle-check" size={15} />
          </Show>
          <span>
            {props.status}
            <Show when={props.status === 'LIVE' && props.port !== undefined}>
              <span class="rf-livepill__port"> :{props.port}</span>
            </Show>
          </span>
        </span>
        <Show when={props.onSelectSidebar}>{projectControl()}</Show>
      </div>
      <Show when={props.onSelectSidebar}>
        {(select) => <WorkspaceNavigation select={select()} drawer={props.drawer} />}
      </Show>
      <button
        type="button"
        class="rf-cmdbar"
        data-action="open-palette"
        onClick={props.onSearch}
        aria-label={COMMAND_SEARCH}
        title={COMMAND_SEARCH}
      >
        <Icon name="search" size={16} />
        <span class="rf-cmdbar__hint">
          Search<span> workspace</span>
          <span> and starters</span>
        </span>
        <span class="rf-kbd">{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</span>
      </button>
      <div class="rf-header__actions">
        {props.views}
        <Show when={props.onOpenPreviewTab}>{(open) => <PreviewTabAction open={open()} />}</Show>
        <Show when={!props.onSelectSidebar}>{projectControl()}</Show>
        <RepositoryLink url={resolveRepositoryUrl(import.meta.env.VITE_RIFTY_REPOSITORY_URL)} />
        <button
          type="button"
          class="rf-btn rf-chat-toggle"
          aria-label={props.chatOpen ? 'Close chat' : '+chat'}
          title={props.chatOpen ? 'Close chat' : 'Open chat'}
          disabled={!props.hasProject}
          aria-pressed={props.chatOpen}
          onClick={props.onToggleChat}
        >
          <Icon name="chat" size={17} />
          <span>Chat</span>
        </button>
        <button
          type="button"
          aria-label="Share"
          title="Copy link to this playground"
          class="rf-share"
          data-action="share"
          onClick={props.onShare}
        >
          <Icon name="share" size={16} />
          <span>Share</span>
        </button>
      </div>
    </header>
  );
}
