import { Show } from 'solid-js';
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
  onSaveScratch?(): void;
  saveDisabled?: boolean;
  /** Click handler for the Export button (downloads the workspace archive). */
  onExport?: () => void;
  /** Disable Export (e.g. while the dev server is running). */
  exportDisabled?: boolean;
  /** Tooltip explaining what Export does / why it is disabled. */
  exportTitle?: string;
  gitBranch?: string;
  onGit?(): void;
  onTerminal?(): void;
  terminalVisible?: boolean;
}) {
  const memory = (): boolean => props.storageMode === 'memory' || !props.isOpfs;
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
    if (props.storageUsage !== undefined && props.storageQuota !== undefined) {
      return `${scope} · ${props.storageUsage} / ${props.storageQuota} bytes`;
    }
    return scope;
  };

  return (
    <footer class="rf-statusbar" data-storage-mode={memory() ? 'memory' : 'opfs'}>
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
          title="Toggle terminal"
          aria-label="Toggle terminal"
          onClick={props.onTerminal}
        >
          <Icon name="terminal" size={16} />
          <span>Terminal</span>
        </button>
      </Show>
      <span
        class="rf-status__item rf-status__coi"
        title={props.coi ? 'Cross-origin isolated' : 'Not cross-origin isolated'}
      >
        <Icon name={props.coi ? 'shield-check' : 'info'} size={15} />
        <span>
          <Show when={props.coi}>
            <span class="rf-status__origin">Cross-origin </span>
          </Show>
          <span data-coi={props.coi}>{props.coi ? 'Isolated' : 'Not isolated'}</span>
        </span>
      </span>
      <span class="rf-status__spacer" />
      <Show when={props.dirty}>
        <span class="rf-status__unsaved" data-ephemeral={memory()}>
          <span>{memory() ? 'EPHEMERAL' : 'UNSAVED'}</span>
          <Show when={props.onSaveScratch}>
            <button
              type="button"
              aria-label="Save scratch project"
              title={
                memory()
                  ? 'Save as a project for this session only'
                  : 'Save as a project in this browser'
              }
              disabled={props.saveDisabled}
              onClick={() => props.onSaveScratch?.()}
            >
              Save<span> project</span>
            </button>
          </Show>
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
        onClick={() => props.onExport?.()}
        disabled={props.exportDisabled}
        aria-label={props.exportDisabled ? 'Export locked. Stop to export' : undefined}
        title={props.exportTitle}
      >
        <Icon name={props.exportDisabled ? 'lock' : 'file-arrow-down'} size={14} />
        <span>
          Export
          <Show when={props.exportDisabled}>
            <span class="rf-status__stop"> (stop first)</span>
          </Show>
        </span>
      </button>
      <span
        class="rf-status__item rf-status__badge"
        data-storage-badge
        data-tone={storageTone()}
        title={`${storageLabel()} · ${storageTitle()}`}
      >
        <Icon name="database" size={14} />
        <Show
          when={!memory()}
          fallback={
            <span>
              <span class="rf-status__scope">Memory · </span>Session only
            </span>
          }
        >
          <span>
            <span class="rf-status__scope">
              <span>Browser </span>storage ·{' '}
            </span>
            {durability()}
          </span>
        </Show>
      </span>
    </footer>
  );
}
