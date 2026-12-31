/** One chooser for project management and searchable starters (ADR-0165/0747). */
import { type JSX, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { scratchDisplayName, starterAction } from '../glue/project-display-name.ts';
import type { ActiveId, Project, Scratch } from '../glue/project-index.ts';
import type { StarterGroup } from '../glue/starter.ts';
import type { Preset } from '../presets.ts';
import { ProjectsTab, type RowAction } from './ProjectsTab.tsx';
import { StartersTab, matchesStarter, starterGroups } from './StartersTab.tsx';
import { containTab, recoverOverlayFocus } from './contain-tab.ts';
import { Icon } from './icons.tsx';
import { trackListScroll } from './list-scroll.ts';

export function Launcher(props: {
  open: boolean;
  notice?: JSX.Element;
  firstRun?: boolean;
  tab: 'starters' | 'projects';
  presets: readonly Preset[];
  projects: readonly Project[];
  scratch: Scratch | null;
  activeId: ActiveId;
  ownerBlocked: boolean;
  instantPrepareLabel?: string;
  persistenceProgress?: { readonly persisted: number; readonly total: number };
  storage: 'opfs' | 'memory';
  storagePersisted?: boolean;
  menuFor: string | null;
  archiveBlocked?: boolean;
  q: string;
  cat: 'all' | StarterGroup;
  glyphFor(starter: string): { text: string; color: string; label: string; port: number };
  onTab(tab: 'starters' | 'projects'): void;
  onClose(): void;
  onSearch(q: string): void;
  onCat(cat: 'all' | StarterGroup): void;
  onPickStarter(id: string): void;
  onSwitch(id: ActiveId): void;
  onSave(): void;
  onMenu(id: string | null): void;
  onMenuAction(id: string, action: RowAction): void;
  onResetSandbox(): void;
}) {
  const count = (): number => props.projects.length + (props.scratch ? 1 : 0);
  const query = () => props.q.trim().toLowerCase();
  const editingScratch = () => !props.firstRun && props.activeId === 'scratch';
  const action = (id: string) => starterAction(id, props.scratch, editingScratch());
  const category = () => (query() ? 'all' : props.cat);
  const starters = createMemo(() =>
    props.presets.filter((p) => matchesStarter(p, query(), category())),
  );
  const projects = createMemo(() =>
    !query()
      ? props.projects
      : props.projects.filter((p) =>
          `${p.name} ${props.glyphFor(p.starter).label}`.toLowerCase().includes(query()),
        ),
  );
  const scratch = () =>
    props.scratch &&
    scratchDisplayName(props.glyphFor(props.scratch.starter).label).toLowerCase().includes(query())
      ? props.scratch
      : null;
  const matchesProject = () => projects().length > 0 || !!scratch();
  const resultCount = () => starters().length + projects().length + (scratch() ? 1 : 0);
  const [focused, setFocused] = createSignal<HTMLElement>();
  let search: HTMLInputElement | undefined;
  let list: HTMLDivElement | undefined;
  const enterLabel = createMemo(() => {
    if (props.ownerBlocked) return;
    const target = focused();
    if (target && list?.contains(target)) {
      if (target.dataset.preset) return action(target.dataset.preset);
      if (target.dataset.project)
        return target.dataset.active === 'true' ? 'Return to editor' : 'Open project';
      return target.innerText;
    }
    if (query() || props.tab === 'projects') {
      if (scratch()) return editingScratch() ? 'Return to editor' : 'Open scratch';
      const first = projects()[0];
      if (first)
        return !props.firstRun && props.activeId === first.id ? 'Return to editor' : 'Open project';
    }
    if (!query() && props.tab === 'projects') return;
    const preset = starterGroups(starters())[0]?.items[0];
    return preset && action(preset.id);
  });
  function clearSearch() {
    props.onSearch('');
    search?.focus();
  }
  function switchTab(tab: 'starters' | 'projects') {
    props.onTab(tab);
    search?.focus();
  }

  createEffect(() => {
    if (!props.open) return;
    const previous = document.activeElement;
    queueMicrotask(() => search?.focus({ preventScroll: true }));
    onCleanup(() => {
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    });
  });
  createEffect((previousQuery: string | undefined) => {
    props.tab;
    props.cat;
    list?.scrollTo(0, 0);
    // Escape can remove the focused result. The next key belongs to search.
    if (previousQuery && !props.q && props.open && props.firstRun) search?.focus();
    return props.q;
  });
  function move(e: KeyboardEvent & { currentTarget: HTMLElement }) {
    containTab(e, e.currentTarget);
    if (
      !list ||
      e.isComposing ||
      (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter')
    )
      return;
    const rows = Array.from(
      list.querySelectorAll<HTMLElement>(
        '[data-preset]:enabled,[data-project][role="button"],.rf-scratch .rf-project-open:enabled',
      ),
    );
    const current = rows.indexOf(e.target as HTMLElement);
    if (e.target !== search && current === -1) return;
    if (e.key === 'Enter') {
      if (e.target === search) {
        // Closing restores focus synchronously. Don't also activate the opener.
        e.preventDefault();
        rows[0]?.click();
      }
      return;
    }
    e.preventDefault();
    if (e.key === 'ArrowDown') (rows[current + 1] ?? search)?.focus();
    else (current === -1 ? rows.at(-1) : (rows[current - 1] ?? search))?.focus();
  }
  return (
    <Show when={props.open} fallback={props.notice}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: backdrop close — the veil is not an interactive control. Keyboard close is the header Close button (a real <button>) + Escape (handled window-level in App, closes dialog → launcher). */}
      <div class="rf-launcher__veil" data-first={props.firstRun} onClick={() => props.onClose()}>
        <Show when={props.firstRun}>
          <span class="rf-brand">
            <span class="rf-brand__mark" aria-hidden="true" />
            <strong class="rf-wordmark">rifty</strong>
          </span>
          <h1>Open a playground</h1>
        </Show>
        <div
          class="rf-launcher"
          ref={(el) => recoverOverlayFocus(el, () => search?.focus({ preventScroll: true }))}
          tabIndex={-1}
          data-testid="launcher"
          role="dialog"
          aria-label="Project launcher"
          aria-modal="true"
          onFocusIn={(event) => setFocused(event.target as HTMLElement)}
          onKeyDown={move}
          onClick={(e) => {
            if (props.menuFor) props.onMenu(null);
            e.stopPropagation();
          }}
        >
          <header class="rf-launcher__head">
            <Icon name="search" size={20} />
            <input
              ref={search}
              class="rf-launcher__search"
              type="search"
              placeholder="Search starters and projects"
              aria-label="Search starters and projects"
              value={props.q}
              onInput={(e) => props.onSearch(e.currentTarget.value)}
            />
            <Show when={props.q}>
              <span class="rf-palette__count" aria-live="polite">
                {resultCount()} {resultCount() === 1 ? 'result' : 'results'}
              </span>
              <button
                type="button"
                class="rf-launcher__clear"
                aria-label="Clear search"
                onClick={clearSearch}
              >
                Clear
              </button>
            </Show>
            <Show when={!props.firstRun}>
              <button
                type="button"
                class="rf-launcher__close rf-iconbtn"
                aria-label="Close"
                title="Close"
                onClick={props.onClose}
              >
                <Icon name="x" size={18} />
              </button>
            </Show>
          </header>
          <Show when={!query()}>
            <div class="rf-launcher__tabs">
              <button
                type="button"
                class="rf-launcher__tab"
                data-active={props.tab === 'starters'}
                aria-pressed={props.tab === 'starters'}
                onClick={() => switchTab('starters')}
              >
                Starters
              </button>
              <button
                type="button"
                class="rf-launcher__tab"
                data-active={props.tab === 'projects'}
                aria-pressed={props.tab === 'projects'}
                onClick={() => switchTab('projects')}
              >
                Projects<span class="rf-launcher__count">{count()}</span>
              </button>
            </div>
          </Show>
          <Show when={props.instantPrepareLabel}>
            {(label) => (
              <div
                class="rf-launcher__progress"
                role="status"
                aria-label={`Preparing instant project ${label()}`}
              >
                <span class="rf-launcher__progress-spinner" aria-hidden="true" />
                <span>Preparing instant project</span>
                <strong>{label()}</strong>
                <Show when={props.persistenceProgress}>
                  {(progress) => (
                    <span
                      data-testid="project-persistence-progress"
                      data-persisted={progress().persisted}
                      data-total={progress().total}
                    >
                      Saving {progress().persisted}/{progress().total} operations
                    </span>
                  )}
                </Show>
              </div>
            )}
          </Show>
          <div
            class="rf-launcher__content"
            ref={(el) => {
              list = el;
              trackListScroll(el);
            }}
          >
            <div>
              <Show when={query() ? matchesProject() : props.tab === 'projects'}>
                <ProjectsTab
                  projects={projects()}
                  query={query()}
                  inEditor={!props.firstRun}
                  scratch={scratch()}
                  activeId={props.activeId}
                  ownerBlocked={props.ownerBlocked}
                  storage={props.storage}
                  storagePersisted={props.storagePersisted}
                  menuFor={props.menuFor}
                  glyphFor={props.glyphFor}
                  archiveBlocked={props.archiveBlocked}
                  onSwitch={props.onSwitch}
                  onSave={props.onSave}
                  onMenu={props.onMenu}
                  onMenuAction={props.onMenuAction}
                  onNewFromStarter={() => switchTab('starters')}
                  onResetSandbox={props.onResetSandbox}
                />
              </Show>
              <Show when={query() || props.tab === 'starters'}>
                <StartersTab
                  presets={props.presets}
                  action={action}
                  q={props.q}
                  cat={category()}
                  hasProjectMatches={matchesProject()}
                  ownerBlocked={props.ownerBlocked}
                  onPick={props.onPickStarter}
                  onSearch={clearSearch}
                  onCat={(category) => {
                    props.onCat(category);
                    search?.focus();
                  }}
                />
              </Show>
            </div>
          </div>
          <footer class="rf-launcher__footer">
            <span>
              <kbd>↑</kbd>
              <kbd>↓</kbd> {props.menuFor ? 'Actions' : 'Navigate'}
            </span>
            <Show when={enterLabel()}>
              <span>
                <kbd>Enter</kbd> {enterLabel()}
              </span>
            </Show>
            <Show when={props.menuFor || props.q || !props.firstRun}>
              <span>
                <kbd>Esc</kbd> {props.menuFor ? 'Close menu' : props.firstRun ? 'Clear' : 'Close'}
              </span>
            </Show>
            <Show when={!query() && props.tab === 'starters'}>
              <span class="rf-launcher__total">
                {starters().length} {starters().length === 1 ? 'starter' : 'starters'}
              </span>
              <button
                class="rf-launcher__more"
                type="button"
                onClick={() => {
                  if (list)
                    list.scrollTop = list.hasAttribute('data-more')
                      ? list.scrollTop + list.clientHeight
                      : 0;
                }}
              >
                <span>
                  More starters <Icon name="chevron-down" size={15} />
                </span>
                <span>
                  Back to top <Icon name="chevron-up" size={15} />
                </span>
              </button>
            </Show>
          </footer>
          {props.notice}
        </div>
      </div>
    </Show>
  );
}
