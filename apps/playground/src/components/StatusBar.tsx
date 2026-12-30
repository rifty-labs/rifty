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
  exportDisabled?: boolean;
  /** Tooltip explaining what Export does / why it is disabled. */
  exportTitle?: string;
  onImport?(): void;
  importBlock?: string;
  navigation?: JSX.Element;
  views?: JSX.Element;
  gitBranch?: string;
  onGit?(): void;
  onTerminal?(): void;
  terminalVisible?: boolean;
  terminalStatus?: 'idle' | 'running';
}) {
  let badge!: HTMLButtonElement;
  let details!: HTMLElement;
  const terminalLabel = () => {
    if (!props.terminalStatus) return 'Terminal';
    return props.terminalStatus === 'running' ? 'Command running' : 'Shell ready';
  };
  const exportTitle = () =>
    props.exportTitle ??
    (props.exportDisabled
      ? 'Stop the separate server in Terminal before exporting.'
      : 'Download the editable workspace as a .rifty.json archive');
  const [detailsOpen, setDetailsOpen] = createSignal(false);
  function closeDetails() {
    if (details.contains(document.activeElement)) badge.focus();
    setDetailsOpen(false);
  }
  // The Popover API postdates the supported browsers (ADR-0469).
  createEffect(() => {
    if (!detailsOpen()) return;
    const outside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !badge.contains(target) && !details.contains(target))
        setDetailsOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      badge.focus();
      setDetailsOpen(false);
    };
    const blur = () => setDetailsOpen(false);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('keydown', escape, true);
    window.addEventListener('blur', blur);
    onCleanup(() => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      document.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', blur);
    });
  });
  function download() {
    closeDetails();
    props.onExport?.();
  }
  const memory = (): boolean => props.storageMode === 'memory' || !props.isOpfs;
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
    <footer class="rf-statusbar" data-storage-mode={memory() ? 'memory' : 'opfs'}>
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
            <span>Terminal</span>
          </button>
        </Show>
      </div>
      {props.views}
      <span class="rf-status__spacer" />
      <div class="rf-status__info" data-details-open={detailsOpen() || undefined}>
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
        <button
          type="button"
          class="rf-status__item rf-status__export"
          aria-label="Export"
          onClick={download}
          disabled={props.exportDisabled}
          title={exportTitle()}
        >
          <Icon name="file-arrow-down" size={14} />
          <span>
            Export<span class="rf-status__archive"> archive</span>
          </span>
        </button>
        <button
          type="button"
          ref={badge}
          aria-controls="rf-browser-details"
          aria-expanded={detailsOpen()}
          onClick={() => setDetailsOpen((open) => !open)}
          class="rf-status__item rf-status__badge"
          data-storage-badge
          aria-label={memory() ? 'Memory · Session only' : `This browser · Storage ${durability()}`}
          data-tone={storageTone()}
          title={`Browser details${props.onImport ? ', import and export' : props.onExport ? ' and export' : ''} · ${storageLabel()} · ${storageTitle()}`}
        >
          <Icon name="database" size={14} />
          <Show when={!memory()}>
            <span class="rf-status__local">
              {props.storagePersisted === undefined
                ? 'Storage unknown'
                : props.storagePersisted
                  ? 'Persistent storage'
                  : 'Files may be cleared'}
            </span>
          </Show>
          <span class="rf-status__durability">
            <span class="rf-status__scope">
              <Show when={!memory()} fallback="Memory">
                <span class="rf-status__browser">Browser </span>storage
              </Show>
              <span class="rf-status__separator"> ·</span>
            </span>{' '}
            {memory() ? 'Session only' : durability()}
          </span>
        </button>
      </div>
      <section
        ref={details}
        id="rf-browser-details"
        class="rf-browser-details"
        aria-label="Browser details"
        hidden={!detailsOpen()}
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
          <p class="rf-browser-details__archive">
            {props.exportDisabled && !props.onImport
              ? exportTitle()
              : 'The .rifty.json archive includes project files and Git history. It excludes node_modules.'}
          </p>
          <div class="rf-browser-details__actions">
            <button
              class="rf-btn rf-browser-details__export"
              type="button"
              disabled={props.exportDisabled}
              title={exportTitle()}
              onClick={download}
            >
              <Icon name="file-arrow-down" size={15} /> Export archive
            </button>
            <Show when={props.onImport}>
              <div>
                <button
                  class="rf-btn"
                  type="button"
                  disabled={!!props.importBlock}
                  aria-describedby="rf-archive-import-hint"
                  onClick={() => {
                    closeDetails();
                    props.onImport?.();
                  }}
                >
                  <Icon name="folder-open" size={15} /> Import archive
                </button>
                <p id="rf-archive-import-hint" class="rf-browser-details__kind">
                  {props.importBlock ?? 'Import replaces workspace files.'}
                </p>
              </div>
            </Show>
          </div>
        </Show>
        <details class="rf-browser-details__capabilities">
          <summary>
            <Icon name="chevron-right" size={15} />
            Browser capabilities
          </summary>
          <p>{props.coi ? 'Shared memory available' : 'Shared memory unavailable'}</p>
          <p class="rf-browser-details__kind">
            Cross-origin <span data-coi={props.coi}>{props.coi ? 'Isolated' : 'Not isolated'}</span>
          </p>
        </details>
      </section>
    </footer>
  );
}
