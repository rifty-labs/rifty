import { validateShellInput } from '@riftydev/shell';
import type {
  TerminalCompleter,
  TerminalGhostSuggestionProvider,
  TerminalHistoryRecord,
  TerminalInputResult,
  TerminalLineHighlighter,
  TerminalRawInput,
  TerminalRewriteRule,
} from '@riftydev/terminal';
import type { Diagnostic } from '@riftydev/ts-language-service/lsp-types';
import { For, Index, type JSX, Show, createEffect, createMemo, createSignal } from 'solid-js';
import type {
  TerminalCommandPresenter,
  TerminalSessionSnapshot,
} from '../adapters/playground-terminal-ui.ts';
import { ProblemsPanel } from './ProblemsPanel.tsx';
import type { TerminalDims } from './TerminalPanel.tsx';
import { TerminalSlot } from './TerminalSlot.tsx';
import { adjacentTab, followActiveTab } from './active-tab.ts';
import { Icon } from './icons.tsx';

function sessionState(session: TerminalSessionSnapshot): string {
  if (session.status === 'running') return 'Running';
  return session.exitCode === undefined ? 'Idle' : `Exit ${session.exitCode}`;
}

function sessionDescription(session: TerminalSessionSnapshot): string {
  return [session.lastCommand, sessionState(session)].filter(Boolean).join(' · ');
}

export function BottomPanel(props: {
  collapsed: boolean;
  actions?: JSX.Element;
  maximized?: boolean;
  sessions: readonly TerminalSessionSnapshot[];
  activeSessionId: string;
  projectSessionId?: string;
  terminalReveal?: { readonly focusId?: string };
  onToggleCollapse(): void;
  onSelectSession(id: string): void;
  onCreateSession(): void;
  onCloseSession(id: string, active: boolean): void;
  attach(id: string, write: (chunk: string, stream?: 'stdout' | 'stderr') => void): void;
  bindPresenter?(id: string, presenter: TerminalCommandPresenter): () => void;
  onLine(
    id: string,
    line: string,
    dims: TerminalDims,
  ): TerminalInputResult | Promise<TerminalInputResult>;
  completer?: (id: string, line: string, cursor: number) => ReturnType<TerminalCompleter>;
  onCompletionError?(error: unknown): void;
  commandItems?: () => readonly string[];
  highlighter?: TerminalLineHighlighter;
  ghostSuggestion?: TerminalGhostSuggestionProvider;
  rewriteRules?: () => readonly TerminalRewriteRule[];
  historyRecords?: () => readonly TerminalHistoryRecord[];
  onSignal?(id: string, signal: 'SIGINT' | 'SIGQUIT'): void;
  onRawInput?(id: string, data: TerminalRawInput): void;
  onResize?(id: string, dims: TerminalDims): void;
  onLink?(uri: string, event: MouseEvent): void;
  /** Aggregated TS diagnostics for the Problems tab (ADR-0166 P1.9c), path→diags. */
  diagnostics?: ReadonlyMap<string, readonly Diagnostic[]>;
  /** Problems click-to-jump: `line`/`column` are 1-based Monaco coordinates. */
  onOpenProblem?(path: string, line: number, column: number): void;
}) {
  const sessionIds = createMemo(() => props.sessions.map((session) => session.id));
  const sessionById = (id: string) => props.sessions.find((session) => session.id === id);

  // Bottom-panel tab strip (ADR-0166 P1.9c): terminal sessions plus the permanent
  // Problems tab. Terminal stays the default. The problem COUNT lives in the tab.
  const [view, setView] = createSignal<'terminal' | 'problems'>('terminal');
  const activeTerminal = () => (view() === 'terminal' ? props.activeSessionId : undefined);
  const runningCount = () =>
    props.sessions.filter((session) => session.status === 'running').length;
  function selectTerminal(id: string) {
    if (props.collapsed) props.onToggleCollapse();
    setView('terminal');
    props.onSelectSession(id);
  }
  function navigate(event: KeyboardEvent & { currentTarget: HTMLButtonElement }, index: number) {
    const next = adjacentTab(event.key, index, sessionIds().length);
    if (next === undefined) return;
    event.preventDefault();
    const strip = event.currentTarget.closest('[role=tablist]');
    selectTerminal(sessionIds()[next]!);
    strip?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus();
  }
  const problemCount = createMemo(() => {
    let n = 0;
    for (const diags of props.diagnostics?.values() ?? []) n += diags.length;
    return n;
  });

  let terminalPane: HTMLDivElement | undefined;
  // Only a user action requests focus from outside the terminal pane.
  const focusRequest = createMemo(() => {
    const id = props.terminalReveal?.focusId;
    return id ? { id, from: document.activeElement } : undefined;
  });
  createEffect(() => {
    if (props.terminalReveal) setView('terminal');
  });
  return (
    <section
      class="rf-console rf-card"
      data-collapsed={props.collapsed}
      data-maximized={props.maximized}
      data-testid="terminal-panel"
    >
      <div class="rf-console__head">
        <div class="rf-terminal-tabsbar">
          <div
            class="rf-terminal-tab rf-terminal-tab--problems"
            data-active={view() === 'problems'}
            data-running={false}
          >
            <button
              type="button"
              role="tab"
              class="rf-terminal-tab__select"
              data-testid="problems-tab"
              title="Problems"
              aria-label={problemCount() ? `Problems ${problemCount()}` : 'Problems'}
              aria-selected={view() === 'problems'}
              onClick={() => {
                if (props.collapsed) props.onToggleCollapse();
                setView('problems');
              }}
            >
              <Icon name={problemCount() ? 'triangle-exclamation-fill' : 'list-checks'} size={16} />
              <span class="rf-terminal-tab__label">Problems</span>
              <Show when={problemCount() > 0}>
                <span class="rf-console__badge" data-testid="problems-count">
                  {problemCount()}
                </span>
              </Show>
            </button>
          </div>
          <div
            ref={(el) =>
              followActiveTab(
                el,
                () => activeTerminal() ?? '',
                () => props.sessions.length,
              )
            }
            class="rf-terminal-tabs"
            role="tablist"
            aria-label="Console tabs"
          >
            <For each={sessionIds()}>
              {(id, index) => {
                let select: HTMLButtonElement | undefined;
                const session = () => sessionById(id);
                const isActive = () => id === activeTerminal();
                const isRunning = () => session()?.status === 'running';
                const tabIndex = () => (id === props.activeSessionId ? 0 : -1);
                const closeLabel = (title: string) =>
                  `Close ${title}${isRunning() ? ' and stop its running command' : ''}`;
                const exit = () => {
                  const tab = session();
                  return tab?.status === 'idle' ? tab.exitCode : undefined;
                };
                const icon = () => {
                  if (isRunning()) return 'activity';
                  if (exit() === undefined) return 'terminal';
                  return exit() === 0 ? 'circle-check' : 'triangle-exclamation-fill';
                };
                return (
                  <Show when={session()}>
                    {(current) => (
                      <div
                        class="rf-terminal-tab"
                        data-active={isActive()}
                        data-project={id === props.projectSessionId}
                        data-running={isRunning()}
                      >
                        <button
                          type="button"
                          role="tab"
                          class="rf-terminal-tab__select"
                          ref={select}
                          tabIndex={tabIndex()}
                          title={`${current().title} · ${sessionDescription(current())}`}
                          onKeyDown={(event) => navigate(event, index())}
                          aria-label={current().title}
                          data-session-id={id}
                          data-exit={exit()}
                          aria-selected={isActive()}
                          onClick={() => selectTerminal(id)}
                        >
                          <span class="rf-terminal-status">
                            <Icon name={icon()} size={16} />
                            <Show when={exit() !== undefined || current().lastCommand}>
                              <span
                                class="rf-terminal-result"
                                data-ok={exit() === undefined ? undefined : exit() === 0}
                              >
                                {exit() === undefined
                                  ? current().lastCommand
                                  : sessionState(current())}
                              </span>
                            </Show>
                          </span>
                          <span class="rf-terminal-tab__label">{current().title}</span>
                        </button>
                        {/* A busy tab closes too: closing hangs its command up, as a terminal window. */}
                        <button
                          type="button"
                          class="rf-terminal-tab__close"
                          tabIndex={tabIndex()}
                          aria-label={closeLabel(current().title)}
                          title={isRunning() ? 'Close and stop the running command' : undefined}
                          onKeyDown={(event) => {
                            if (event.key !== 'Escape' || !isRunning()) return;
                            event.stopPropagation();
                            select?.focus();
                          }}
                          onClick={(event) => {
                            event.stopPropagation();
                            // Touch has no hover preview of the consequence.
                            if (
                              isRunning() &&
                              event instanceof PointerEvent &&
                              event.pointerType === 'touch' &&
                              !globalThis.confirm(`${closeLabel(current().title)}?`)
                            )
                              return;
                            props.onCloseSession(id, isActive());
                          }}
                        >
                          <Icon name={isRunning() ? 'octagon-x' : 'x'} size={16} />
                        </button>
                      </div>
                    )}
                  </Show>
                );
              }}
            </For>
          </div>
          <Show when={props.sessions.length > 1}>
            <span class="rf-switcher" title={`All ${props.sessions.length} terminals`}>
              <select
                aria-label="Switch terminal"
                title={`${runningCount()} running`}
                value={props.activeSessionId}
                onChange={(event) => selectTerminal(event.currentTarget.value)}
              >
                <Index each={props.sessions}>
                  {(session) => (
                    <option
                      value={session().id}
                      aria-label={session().title}
                      title={sessionDescription(session())}
                      data-running={session().status === 'running'}
                    >
                      {session().title}
                    </option>
                  )}
                </Index>
              </select>
              <span aria-hidden="true">
                <span class="rf-switcher__prefix">All </span>
                <span>{props.sessions.length}</span>
                <span class="rf-switcher__kind"> terminals</span>
              </span>
              <Icon name="chevron-down" size={15} />
            </span>
          </Show>
          <button
            type="button"
            class="rf-terminal-action"
            aria-label="New terminal"
            title="New terminal"
            onClick={() => {
              setView('terminal');
              props.onCreateSession();
            }}
          >
            <Icon name="plus" size={17} />
            <span class="rf-new-terminal-label">
              New<span> terminal</span>
            </span>
          </button>
        </div>
        <Show when={!props.maximized}>
          <button
            type="button"
            class="rf-console__toggle"
            title={props.collapsed ? 'Expand panel' : 'Collapse panel'}
            aria-expanded={!props.collapsed}
            aria-label={props.collapsed ? 'Expand panel' : 'Collapse panel'}
            onClick={() => props.onToggleCollapse()}
          >
            <Icon name={props.collapsed ? 'chevron-up' : 'minus'} size={16} />
          </button>
        </Show>
        {props.actions}
      </div>
      <div class="rf-console__body">
        <span aria-hidden="true" class="rf-terminal-close-hint">
          <strong>Close terminal and stop command</strong>
          <span>
            Stop<span class="rf-stop__project"> project</span> keeps the terminal open.
          </span>
        </span>
        {/* Terminal stays MOUNTED across a view switch (preserves xterm scrollback +
            the live attach); only its visibility toggles. The Problems body is
            mounted only when its tab is active. */}
        <div
          ref={terminalPane}
          class="rf-console__pane"
          data-view="terminal"
          data-active={view() === 'terminal'}
        >
          <For each={sessionIds()}>
            {(id) => (
              <div
                class="rf-terminal-slot"
                data-session-id={id}
                data-active={id === props.activeSessionId}
              >
                <TerminalSlot
                  running={sessionById(id)?.status === 'running'}
                  testId={id === props.activeSessionId ? 'terminal' : undefined}
                  active={id === activeTerminal()}
                  attach={(write) => props.attach(id, write)}
                  bindPresenter={(presenter) => props.bindPresenter?.(id, presenter) ?? (() => {})}
                  onSignal={(signal) => props.onSignal?.(id, signal)}
                  onRawInput={(data) => props.onRawInput?.(id, data)}
                  onResize={(dims) => props.onResize?.(id, dims)}
                  onLink={props.onLink}
                  focusRequest={focusRequest()?.id === id ? focusRequest() : undefined}
                  paneHasFocus={() => terminalPane?.contains(document.activeElement) ?? false}
                  onLine={(line, dims) => props.onLine(id, line, dims)}
                  completer={
                    props.completer
                      ? (line, cursor) => props.completer?.(id, line, cursor) ?? null
                      : undefined
                  }
                  onCompletionError={props.onCompletionError}
                  commandItems={props.commandItems}
                  highlighter={props.highlighter}
                  ghostSuggestion={props.ghostSuggestion}
                  inputValidator={validateShellInput}
                  rewriteRules={props.rewriteRules}
                  historyRecords={props.historyRecords}
                />
              </div>
            )}
          </For>
        </div>
        <Show when={view() === 'problems'}>
          <div class="rf-console__pane" data-view="problems" data-active={true}>
            <ProblemsPanel
              diagnostics={props.diagnostics ?? new Map()}
              onOpen={(path, line, column) => props.onOpenProblem?.(path, line, column)}
            />
          </div>
        </Show>
      </div>
    </section>
  );
}
