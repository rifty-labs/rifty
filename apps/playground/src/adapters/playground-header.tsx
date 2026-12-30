import { type JSX, Show } from 'solid-js';
import { COMMAND_SEARCH } from '../components/CommandPalette.tsx';
import { PreviewTabAction } from '../components/EditorTabs.tsx';
import { ProjectSwitcherChip } from '../components/ProjectSwitcherChip.tsx';
import { RepositoryLink, resolveRepositoryUrl } from '../components/RepositoryLink.tsx';
import { Icon } from '../components/icons.tsx';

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
  state: 'stopped' | 'starting' | 'running' | 'switching';
  detail: string;
  chatOpen: boolean;
  inlineRun: boolean;
  saveInActions: boolean;
  showRun: boolean;
  showStop: boolean;
  runDisabled: boolean;
  onRun(): void;
  onStop(): void;
  onOpen(): void;
  onSearch(): void;
  onOpenPreviewTab?(): void;
  onToggleChat(): void;
  onShare(): void;
}) {
  const saveButton = () => (
    <Show when={props.onSaveScratch}>
      <button
        type="button"
        class="rf-project-save"
        data-dirty={props.dirty}
        aria-label="Save scratch project"
        title={
          props.sessionOnly
            ? 'Save as a project for this session only'
            : 'Save as a project in this browser'
        }
        disabled={props.saveDisabled}
        onClick={() => props.onSaveScratch?.()}
      >
        <Icon name="save" size={16} />
        <span class="rf-save-title">Save as project</span>
        <span class="rf-save-short">
          Save<span> as</span>…
        </span>
      </button>
    </Show>
  );

  const runActions = () => (
    <>
      <Show when={props.showStop}>
        <button
          type="button"
          class="rf-btn rf-stop"
          aria-label="Stop project process"
          title="Stop project and keep its terminal open"
          onClick={props.onStop}
        >
          <Icon name="stop" size={16} />
          <span>
            Stop<span class="rf-stop__project"> project</span>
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
          <span>
            Run<span class="rf-run__again"> again</span>
          </span>
        </button>
      </Show>
    </>
  );

  return (
    <header class="rf-header rf-card" data-save-in-actions={props.saveInActions}>
      <div class="rf-header__project">
        <span class="rf-brand" aria-hidden={props.launcherOpen && !props.hasProject}>
          <span class="rf-brand__mark" aria-hidden="true" />
          <strong class="rf-wordmark">rifty</strong>
        </span>
        <div class="rf-current-project">
          <ProjectSwitcherChip
            name={props.name}
            scratch={!!props.onSaveScratch}
            dirty={props.dirty}
            onOpen={props.onOpen}
          />
          <Show when={!props.saveInActions}>{saveButton()}</Show>
        </div>
        <span class="rf-process">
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
          <Show when={props.onOpenPreviewTab}>
            {(open) => (
              <PreviewTabAction ready={props.port !== undefined} port={props.port} open={open()} />
            )}
          </Show>
          <Show when={props.inlineRun}>{runActions()}</Show>
        </span>
      </div>
      <button
        type="button"
        class="rf-cmdbar"
        data-action="open-palette"
        onClick={props.onSearch}
        aria-label={COMMAND_SEARCH}
        aria-keyshortcuts="Control+k Meta+k"
        title={COMMAND_SEARCH}
      >
        <Icon name="search" size={16} />
        <span class="rf-cmdbar__hint">
          Search<span> all</span>
        </span>
        <span class="rf-kbd">{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</span>
      </button>
      <div class="rf-header__actions">
        {props.views}
        <Show when={props.saveInActions}>{saveButton()}</Show>
        <Show when={!props.inlineRun}>{runActions()}</Show>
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
