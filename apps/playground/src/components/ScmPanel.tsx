import type { LogEntry } from '@riftydev/git';
import { For, Show, createMemo, createSignal } from 'solid-js';
import {
  type ScmChangeInput,
  type ScmPanelRow,
  type ScmResourceRow,
  scmRowsFromChanges,
} from '../glue/scm-status.ts';
import { Icon } from './icons.tsx';

function commitSubject(entry: LogEntry): string {
  return entry.message.split('\n')[0] || '(no subject)';
}

function shortOid(entry: LogEntry): string {
  return entry.oid.slice(0, 7);
}

function ResourcePath(props: { path: string }) {
  const split = () => props.path.lastIndexOf('/') + 1;
  return (
    <span class="rf-scm__path">
      <Show when={split()}>
        <span class="rf-scm__parent">{props.path.slice(0, split())}</span>
      </Show>
      <span>{props.path.slice(split())}</span>
    </span>
  );
}

function ResourceGroup(props: {
  kind: 'staged' | 'changes';
  title: string;
  rows: readonly ScmPanelRow[];
  onOpen(row: ScmResourceRow): void;
  pendingKey?: string;
  runAction(kind: 'stage' | 'unstage' | 'discard', row: ScmResourceRow): void;
}) {
  const canDiscard = (row: ScmResourceRow): boolean => row.badge !== 'U';
  return (
    <section class="rf-scm__group" hidden={props.rows.length === 0}>
      <h3 class="rf-scm__group-title">
        {props.title}
        <span class="rf-scm__count">{props.rows.length}</span>
      </h3>
      <div class="rf-scm__rows">
        <For each={props.rows}>
          {(row) =>
            'rawStatusMatrixCode' in row ? (
              <div
                class="rf-scm__row"
                data-code="!"
                title={`Unsupported Git status matrix ${row.rawStatusMatrixCode}: ${row.relativePath}`}
              >
                <span class="rf-scm__open">
                  <span class="rf-scm__badge" aria-hidden="true">
                    !
                  </span>
                  <ResourcePath path={row.relativePath} />
                </span>
              </div>
            ) : (
              <div
                class="rf-scm__row"
                data-code={row.badge}
                title={`rifty-git status: ${row.code} ${row.relativePath}`}
              >
                <button
                  type="button"
                  class="rf-scm__open"
                  aria-label={row.relativePath}
                  onClick={() => props.onOpen(row)}
                >
                  <span class="rf-scm__badge" aria-hidden="true">
                    {row.badge}
                  </span>
                  <ResourcePath path={row.relativePath} />
                </button>
                <span class="rf-scm__actions">
                  <Show
                    when={props.kind === 'staged'}
                    fallback={
                      <>
                        <button
                          type="button"
                          class="rf-scm__action"
                          title={`Stage ${row.relativePath}`}
                          aria-label={`Stage ${row.relativePath}`}
                          disabled={props.pendingKey !== undefined}
                          onClick={() => props.runAction('stage', row)}
                        >
                          <Icon name="plus" size={14} /> Stage
                        </button>
                        <Show when={canDiscard(row)}>
                          <button
                            type="button"
                            class="rf-scm__action rf-scm__action--discard"
                            title={`Discard ${row.relativePath}`}
                            aria-label={`Discard ${row.relativePath}`}
                            disabled={props.pendingKey !== undefined}
                            onClick={() => props.runAction('discard', row)}
                          >
                            <Icon name="arrow-rotate-left" size={14} /> <span>Discard</span>
                          </button>
                        </Show>
                      </>
                    }
                  >
                    <button
                      type="button"
                      class="rf-scm__action"
                      title={`Unstage ${row.relativePath}`}
                      aria-label={`Unstage ${row.relativePath}`}
                      disabled={props.pendingKey !== undefined}
                      onClick={() => props.runAction('unstage', row)}
                    >
                      <Icon name="minus" size={14} /> Unstage
                    </button>
                  </Show>
                </span>
              </div>
            )
          }
        </For>
      </div>
    </section>
  );
}

export function ScmPanel(props: {
  root: string;
  branch?: string;
  changes: readonly ScmChangeInput[];
  history: readonly LogEntry[];
  /** The last read of the repository failed: what is shown is the one before it, if any. */
  degraded?: boolean;
  onOpenChange(row: ScmResourceRow): void;
  onStage(row: ScmResourceRow): Promise<void>;
  onUnstage(row: ScmResourceRow): Promise<void>;
  onDiscard(row: ScmResourceRow): Promise<void>;
  onCommit(message: string): Promise<void>;
}) {
  const groups = createMemo(() => scmRowsFromChanges(props.changes, props.root));
  const unread = () => !!props.degraded && !props.changes.length && !props.history.length;
  const [pendingKey, setPendingKey] = createSignal<string | undefined>();
  const [commitMessage, setCommitMessage] = createSignal('');
  const [commitPending, setCommitPending] = createSignal(false);
  const commitReason = createMemo(() => {
    if (commitPending()) return 'Committing…';
    if (pendingKey()) return 'Updating changes…';
    if (unread()) return 'Git status unavailable';
    const { staged, changes } = groups();
    if (changes.some((row) => 'rawStatusMatrixCode' in row)) return 'Unsupported Git status';
    if (!staged.length) return changes.length ? 'Stage changes to commit' : 'Working tree clean';
    if (!commitMessage().trim()) return 'Enter a commit message';
    return '';
  });

  async function runAction(
    kind: 'stage' | 'unstage' | 'discard',
    row: ScmResourceRow,
  ): Promise<void> {
    const key = `${kind}:${row.path}:${row.code}`;
    if (pendingKey() !== undefined) return;
    setPendingKey(key);
    try {
      if (kind === 'stage') await props.onStage(row);
      else if (kind === 'unstage') await props.onUnstage(row);
      else await props.onDiscard(row);
    } catch {
      // App owns the user-visible error; this panel only owns pending state.
    } finally {
      setPendingKey(undefined);
    }
  }

  async function submitCommit(): Promise<void> {
    if (commitReason()) return;
    setCommitPending(true);
    try {
      await props.onCommit(commitMessage());
      setCommitMessage('');
    } catch {
      // App owns the user-visible error; keep the message for retry.
    } finally {
      setCommitPending(false);
    }
  }

  return (
    <div class="rf-scm" aria-label="Git">
      <div class="rf-explorer__head">
        <Icon name="branch" size={16} class="rf-explorer__title" />
        <Show when={props.branch}>
          {(branch) => (
            <span class="rf-scm__branch" title={`GIT · ${branch()}`}>
              {branch()}
            </span>
          )}
        </Show>
      </div>

      <div class="rf-scm__scroll">
        <form
          class="rf-scm__commit-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submitCommit();
          }}
        >
          <textarea
            class="rf-scm__message"
            aria-label="Commit message"
            placeholder="Commit message"
            rows={3}
            value={commitMessage()}
            disabled={commitPending()}
            onInput={(e) => setCommitMessage(e.currentTarget.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void submitCommit();
              }
            }}
          />
          <button
            type="submit"
            class="rf-btn rf-scm__commitbtn"
            aria-describedby="rf-commit-hint"
            disabled={!!commitReason()}
          >
            <Icon name="commit" size={16} />
            Commit
          </button>
          <span id="rf-commit-hint" class="rf-scm__hint" aria-live="polite">
            {commitReason() || (/Mac/.test(navigator.platform) ? '⌘ Enter' : 'Ctrl + Enter')}
          </span>
        </form>
        <ResourceGroup
          kind="staged"
          title="Staged Changes"
          rows={groups().staged}
          onOpen={props.onOpenChange}
          pendingKey={pendingKey()}
          runAction={runAction}
        />
        <ResourceGroup
          kind="changes"
          title="Changes"
          rows={groups().changes}
          onOpen={props.onOpenChange}
          pendingKey={pendingKey()}
          runAction={runAction}
        />

        <section class="rf-scm__group">
          <h3 class="rf-scm__group-title">History</h3>
          <Show
            when={props.history.length > 0}
            fallback={
              <p class="rf-scm__empty">{unread() ? 'History unavailable' : 'No commits'}</p>
            }
          >
            <div class="rf-scm__history">
              <For each={props.history}>
                {(entry) => (
                  <div class="rf-scm__commit" title={entry.oid}>
                    <span class="rf-scm__oid">{shortOid(entry)}</span>
                    <span class="rf-scm__subject">{commitSubject(entry)}</span>
                    <span class="rf-scm__author">{entry.author.name}</span>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </section>
      </div>
    </div>
  );
}
