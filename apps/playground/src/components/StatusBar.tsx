import { type JSX, Show, createEffect, createResource, createSignal, onCleanup } from 'solid-js';
import type { Mode } from '../adapters/useMode.ts';
import { statusStorageChip } from '../glue/degraded-storage.ts';
import { Icon } from './icons.tsx';

const languageNames: Readonly<Record<string, string>> = {
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  json: 'JSON',
  css: 'CSS',
  html: 'HTML',
  markdown: 'Markdown',
  plaintext: 'Plain text',
};

function storageSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const unit = Math.min(Math.floor(Math.log2(bytes) / 10), 3);
  const value = (bytes / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 1 });
  return `${value} ${['B', 'KiB', 'MiB', 'GiB'][unit]}`;
}

async function siteStorageUsage(): Promise<string> {
  try {
    const { usage, quota } = await navigator.storage.estimate();
    if (usage !== undefined && quota !== undefined)
      return `Site storage · ${storageSize(usage)} of ${storageSize(quota)} used`;
  } catch {
    // Blocked storage still leaves the project controls available.
  }
  return 'Site storage estimate unavailable';
}

export function StatusBar(props: {
  mode: Mode;
  modeLabel: string;
  activeFile: string;
  language: string;
  isOpfs: boolean;
  storageMode?: 'opfs' | 'memory';
  storagePersisted?: boolean;
  storageUsage?: number;
  storageQuota?: number;
  storageReason?: string;
  coi: boolean;
  activeName?: string;
  activeStarter?: string;
  dirty?: boolean;
  /** Click handler for the Export button (downloads the workspace archive). */
  onExport?: () => void;
  onStop?: () => void;
  /** Disable Export (e.g. while the dev server is running). */
  exportDisabled?: boolean;
  /** Tooltip explaining what Export does / why it is disabled. */
  exportTitle?: string;
  navigation?: JSX.Element;
  views?: JSX.Element;
  gitBranch?: string;
  onGit?(): void;
  onTerminal?(): void;
  terminalVisible?: boolean;
  terminalStatus?: 'idle' | 'running';
}) {
  let details: HTMLElement | undefined;
  const locked = () => Boolean(props.exportDisabled && props.onStop);
  const [explaining, setExplaining] = createSignal(false);
  createEffect(() => {
    if (!locked() || !explaining()) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExplaining(false);
    };
    // Monaco can own the keyboard while the pointer is over Export.
    window.addEventListener('keydown', dismiss, true);
    onCleanup(() => window.removeEventListener('keydown', dismiss, true));
  });
  const terminalLabel = () => {
    if (!props.terminalStatus) return 'Terminal';
    return props.terminalStatus === 'running' ? 'Command running' : 'Shell ready';
  };
  const exportTitle = () =>
    props.exportTitle ??
    (props.exportDisabled
      ? 'Stop the project and its servers to export the workspace.'
      : 'Download the editable workspace as a .json archive');
  const memory = (): boolean => props.storageMode === 'memory' || !props.isOpfs;
  const [detailsOpen, setDetailsOpen] = createSignal(false);
  const [usage] = createResource(() => detailsOpen() && !memory(), siteStorageUsage);
  const storageLabel = (): string => {
    if (memory()) return statusStorageChip('memory').label; // 'Memory · session only'
    if (props.storagePersisted === undefined) return 'OPFS · unknown';
    if (props.storagePersisted === false) return 'OPFS · best effort';
    return 'OPFS · persisted';
  };
  const storageTone = (): 'ok' | 'warn' =>
    !memory() && props.storagePersisted === true ? 'ok' : 'warn';
  const durability = () =>
    props.storagePersisted === undefined
      ? 'status unknown'
      : props.storagePersisted
        ? 'persistent'
        : 'may be cleared';
  const storageTitle = (): string => {
    if (props.storageReason) return props.storageReason;
    const scope = memory()
      ? 'Files are kept in this session only'
      : props.storagePersisted === false
        ? 'Browser storage (OPFS) can be cleared when disk space runs low'
        : 'Origin private file system (OPFS) in this browser';
    if (!memory() && props.storageUsage !== undefined && props.storageQuota !== undefined) {
      return `${scope} · Site storage at startup · ${props.storageUsage} / ${props.storageQuota} bytes`;
    }
    return scope;
  };

  return (
    <footer
      class="rf-statusbar"
      data-storage-mode={memory() ? 'memory' : 'opfs'}
      onFocusOut={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          details?.hidePopover();
      }}
    >
      <div class="rf-status__tools">
        {props.navigation}
        <Show when={props.gitBranch}>
          {(branch) => (
            <button
              type="button"
              class="rf-status__item rf-status__branch"
              title={`rifty-git branch · ${branch()}`}
              aria-label={branch()}
              onClick={props.onGit}
            >
              <Icon name="branch" size={15} />
              <span>{branch()}</span>
            </button>
          )}
        </Show>
        <Show when={props.onTerminal}>
          <button
            type="button"
            class="rf-status__item rf-status__terminal"
            aria-pressed={props.terminalVisible}
            data-running={props.terminalStatus === 'running'}
            title={`Toggle terminal · ${terminalLabel()}`}
            aria-label={`Toggle terminal · ${terminalLabel()}`}
            onClick={props.onTerminal}
          >
            <Icon
              name={
                !props.terminalVisible && props.terminalStatus === 'running'
                  ? 'activity'
                  : 'terminal'
              }
              size={16}
            />
            <span>
              Terminal
              <Show when={!props.terminalVisible && props.terminalStatus}>
                <span class="rf-status__command">
                  <span> · </span>
                  {props.terminalStatus === 'running' ? 'Running' : 'Ready'}
                </span>
              </Show>
            </span>
          </button>
        </Show>
      </div>
      {props.views}
      <span class="rf-status__spacer" />
      <div class="rf-status__info">
        <Show when={props.dirty}>
          <span class="rf-status__unsaved" data-ephemeral={memory()}>
            <span>{memory() ? 'EPHEMERAL' : 'UNSAVED'}</span>
          </span>
        </Show>
        <span
          class="rf-status__item rf-status__language"
          data-mode={props.mode}
          title={[props.activeName, props.activeStarter, props.modeLabel, props.activeFile]
            .filter(Boolean)
            .join(' · ')}
        >
          {languageNames[props.language] ?? props.language}
        </span>
        <span
          class="rf-status__download"
          onMouseEnter={() => setExplaining(true)}
          onMouseLeave={(event) => {
            if (!event.currentTarget.matches(':focus-within')) setExplaining(false);
          }}
        >
          <button
            type="button"
            class="rf-status__item rf-status__export"
            aria-label="Export"
            onClick={() => {
              if (props.exportDisabled) setExplaining(true);
              else props.onExport?.();
            }}
            disabled={props.exportDisabled && !locked()}
            aria-disabled={locked() || undefined}
            title={locked() ? undefined : exportTitle()}
            aria-describedby={locked() ? 'rf-export-help' : undefined}
            onFocus={() => setExplaining(true)}
            onBlur={() => setExplaining(false)}
          >
            <Icon name={locked() ? 'file' : 'file-arrow-down'} size={14} />
            Export
            <Show when={locked()}>
              <span aria-hidden="true">after stop</span>
            </Show>
          </button>
          <Show when={locked()}>
            <span
              id="rf-export-help"
              class="rf-status__export-help"
              role="tooltip"
              hidden={!explaining()}
            >
              Stop the project to export.
            </span>
          </Show>
        </span>
        <button
          type="button"
          popovertarget="rf-browser-details"
          class="rf-status__item rf-status__badge"
          data-storage-badge
          data-tone={storageTone()}
          title={`Browser details · ${storageLabel()} · ${storageTitle()}`}
        >
          <Icon name="database" size={14} />
          <Show
            when={!memory()}
            fallback={
              <span>
                <span class="rf-status__scope">
                  Memory<span class="rf-status__separator"> · </span>
                </span>
                Session only
              </span>
            }
          >
            <span>
              <span class="rf-status__scope">
                <span>Browser </span>storage<span class="rf-status__separator"> · </span>
              </span>
              {durability()}
            </span>
          </Show>
        </button>
        <section
          ref={details}
          id="rf-browser-details"
          class="rf-browser-details"
          aria-label="Browser details"
          popover="auto"
          onBeforeToggle={(event) => setDetailsOpen(event.newState === 'open')}
        >
          <strong>
            <Icon name="database" size={16} />
            {memory() ? 'Files in this session' : 'Files in this browser'}
          </strong>
          <p>
            {memory()
              ? 'Files are kept in memory. Export before closing this tab.'
              : props.storagePersisted === undefined
                ? 'This browser could not confirm whether your files will be kept.'
                : props.storagePersisted
                  ? 'Your files stay in this browser until you clear its site data.'
                  : 'This browser may clear your files when disk space runs low.'}
          </p>
          <Show when={props.storageReason}>
            <p>{props.storageReason}</p>
          </Show>
          <Show when={!memory() && detailsOpen()}>
            <p class="rf-browser-details__kind">Origin private file system (OPFS)</p>
            <p class="rf-browser-details__usage" aria-live="polite">
              {usage.loading ? 'Checking site storage…' : usage()}
            </p>
          </Show>
          <Show when={props.onExport}>
            <Show when={props.exportDisabled}>
              <p class="rf-browser-details__prerequisite">
                {props.onStop ? 'Stop the project first to export your files.' : exportTitle()}
              </p>
            </Show>
            <div class="rf-browser-details__export">
              <Show when={props.onStop}>
                <button class="rf-btn" type="button" onClick={() => props.onStop?.()}>
                  <Icon name="stop" size={14} /> Stop project
                </button>
              </Show>
              <button
                class="rf-btn"
                type="button"
                disabled={props.exportDisabled}
                onClick={() => {
                  details?.hidePopover();
                  props.onExport?.();
                }}
              >
                <Icon name="file-arrow-down" size={15} /> Export archive
              </button>
            </div>
          </Show>
          <strong class="rf-status__coi">
            <Icon name="browser" size={16} />
            {props.coi ? 'Shared memory available' : 'Shared memory unavailable'}
          </strong>
          <p class="rf-browser-details__kind">
            Cross-origin <span data-coi={props.coi}>{props.coi ? 'Isolated' : 'Not isolated'}</span>
          </p>
        </section>
      </div>
    </footer>
  );
}
