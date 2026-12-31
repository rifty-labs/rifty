/**
 * Global command palette (⌘K / Ctrl-K) — the top-bar command bar's action.
 * Sections: templates, workspace files, shell actions. Pure UI: items (with
 * their `run`) are built by the App when the palette opens.
 *
 * Modal behavior: <dialog> semantics, Tab trapped inside the panel, Escape
 * handled at document level (so it works wherever focus is), and focus is
 * restored to the pre-open element on close.
 */
import {
  For,
  Show,
  batch,
  createEffect,
  createMemo,
  createSelector,
  createSignal,
  onCleanup,
  onMount,
} from 'solid-js';
import type { Preset } from '../presets.ts';
import { FileGlyph } from './FileGlyph.tsx';
import { StarterContent } from './StartersTab.tsx';
import { containTab } from './contain-tab.ts';
import { Icon, type IconName } from './icons.tsx';
import { trackListScroll } from './list-scroll.ts';
import { searchMatch } from './search-match.tsx';

export interface PaletteItem {
  readonly id: string;
  /** Section header the item is grouped under (insertion order). */
  readonly section: string;
  readonly label: string;
  /** Dim mono hint on the right (e.g. a path or shortcut). */
  readonly hint?: string;
  readonly keyword?: string;
  readonly description?: string;
  readonly enter?: string;
  readonly starter?: Preset;
  readonly sectionNote?: string;
  readonly icon?: IconName;
  readonly glyph?: { text: string; color: string };
  readonly currentProject?: boolean;
  /** Live admission predicate; checked again for keyboard activation. */
  readonly disabled?: () => boolean;
  run(): void;
}

export function activatePaletteItem(item: PaletteItem, onClose: () => void): boolean {
  if (item.disabled?.()) return false;
  onClose();
  item.run();
  return true;
}

interface PaletteProps {
  open: boolean;
  compact?: boolean;
  items: readonly PaletteItem[];
  onClose(): void;
}

export function CommandPalette(props: PaletteProps) {
  return (
    <Show when={props.open}>
      <OpenPalette compact={props.compact} items={props.items} onClose={props.onClose} />
    </Show>
  );
}

export const ARCHIVE_SECTION = 'Import & export';
export const COMMAND_SEARCH = 'Search commands, projects, files and starters';

function OpenPalette(props: Omit<PaletteProps, 'open'>) {
  const [query, setQuery] = createSignal('');
  const [cursor, setCursor] = createSignal(0);
  let inputEl: HTMLInputElement | undefined;
  let panelEl: HTMLDialogElement | undefined;
  let listEl: HTMLDivElement | undefined;

  // Keep the original objects as Solid keys. Keyboard indices follow the
  // supplied order, even if items for one section are interleaved.
  const matches = createMemo(() => {
    const q = query().trim().toLowerCase();
    const items: PaletteItem[] = [];
    const positions = new Map<PaletteItem, number>();
    const groups = new Map<string, PaletteItem[]>();
    for (const item of props.items) {
      if (
        q &&
        item.section.toLowerCase() !== q &&
        !item.label.toLowerCase().includes(q) &&
        !item.hint?.toLowerCase().includes(q) &&
        !item.keyword?.includes(q)
      )
        continue;
      positions.set(item, items.length);
      items.push(item);
      const section = item.section;
      const group = groups.get(section);
      if (group) group.push(item);
      else groups.set(section, [item]);
    }
    return { items, positions, groups, sections: [...groups.keys()] };
  });
  const active = () => matches().items[cursor()];
  const isActive = createSelector(active);
  const archive = () => !query().trim() && matches().groups.get(ARCHIVE_SECTION)?.[0];

  function search(value: string) {
    batch(() => {
      setQuery(value);
      setCursor(0);
    });
  }

  onMount(() => {
    const previous = document.activeElement;
    queueMicrotask(() => inputEl?.focus());
    // Document-level Escape: still closes after focus wanders (e.g. Tab).
    const onDocKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        props.onClose();
      }
    };
    document.addEventListener('keydown', onDocKey, true);
    onCleanup(() => {
      document.removeEventListener('keydown', onDocKey, true);
      if (previous instanceof HTMLElement) previous.focus();
    });
  });

  // Reset the cursor when filtering shrinks the list under it.
  createEffect(() => {
    if (cursor() >= matches().items.length) setCursor(0);
  });

  // Preserve manual scroll on live list updates.
  createEffect(() => {
    cursor();
    query();
    queueMicrotask(() => {
      listEl?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
    });
  });

  function highlight(item: PaletteItem): void {
    const index = matches().positions.get(item);
    if (index !== undefined) setCursor(index);
  }

  function moreResults() {
    if (!listEl) return;
    const bottom = listEl.getBoundingClientRect().bottom;
    for (const row of listEl.querySelectorAll<HTMLButtonElement>('.rf-palette__item:enabled')) {
      if (row.getBoundingClientRect().bottom <= bottom) continue;
      row.focus({ preventScroll: true });
      inputEl?.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'start' });
      return;
    }
    listEl.scrollTop = listEl.scrollHeight;
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (panelEl) containTab(e, panelEl);
    if (e.key === 'PageDown' && listEl?.hasAttribute('data-more')) {
      e.preventDefault();
      moreResults();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      // A focused result would handle Enter itself, even after the highlight moves.
      inputEl?.focus({ preventScroll: true });
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      setCursor((c) => Math.max(0, Math.min(c + delta, matches().items.length - 1)));
    } else if (e.key === 'Enter' && e.target === inputEl && !e.isComposing) {
      e.preventDefault();
      const item = active();
      if (item) activatePaletteItem(item, props.onClose);
    }
  }

  // Put controls after the initial commands only if Shift+Tab from search
  // can still reach a result. A whole section (e.g. Import) can be disabled.
  const controlsAfterFirstGroup = createMemo(() => {
    const { items, sections } = matches();
    return items.some((item) => item.section !== sections[0] && !item.disabled?.());
  });
  function PaletteControls() {
    return (
      <>
        <button
          type="button"
          class="rf-palette__close rf-iconbtn"
          aria-label="Close"
          title="Close"
          onClick={props.onClose}
        >
          <Icon name="x" size={18} />
        </button>
        <div class="rf-palette__paging">
          <Show when={archive()}>
            {(first) => (
              <button
                type="button"
                class="rf-palette__archives"
                onClick={() => {
                  const item = first();
                  search(ARCHIVE_SECTION);
                  highlight(item);
                  inputEl?.select();
                }}
              >
                <Icon name="package" size={14} /> {ARCHIVE_SECTION}
              </button>
            )}
          </Show>
          <button
            type="button"
            class="rf-palette__more"
            onClick={moreResults}
            title="Next page of results (Page Down)"
          >
            More results <Icon name="chevron-down" size={15} />
          </button>
        </div>
      </>
    );
  }

  return (
    <div
      class="rf-palette"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
      onKeyDown={onKeyDown}
    >
      <dialog ref={panelEl} open class="rf-palette__panel" aria-label="Command palette">
        <search data-testid="command-palette">
          <div class="rf-palette__inputrow">
            <Icon name="search" size={20} />
            <input
              ref={inputEl}
              class="rf-palette__input"
              type="text"
              placeholder={props.compact ? 'Search everywhere' : COMMAND_SEARCH}
              aria-label={COMMAND_SEARCH}
              value={query()}
              onInput={(e) => search(e.currentTarget.value)}
            />
            <span class="rf-palette__count" aria-live="polite">
              {matches().items.length} {matches().items.length === 1 ? 'result' : 'results'}
            </span>
            <Show when={query()}>
              <button
                type="button"
                class="rf-launcher__clear"
                aria-label="Clear search"
                onClick={() => {
                  search('');
                  inputEl?.focus();
                }}
              >
                Clear
              </button>
            </Show>
          </div>
          <div
            ref={(el) => {
              listEl = el;
              trackListScroll(el);
            }}
            class="rf-palette__list"
          >
            <div>
              <Show when={!controlsAfterFirstGroup()}>
                <PaletteControls />
              </Show>
              <For each={matches().sections}>
                {(section, index) => (
                  <>
                    <div class="rf-palette__section">
                      {section}
                      <Show when={matches().groups.get(section)?.[0]?.sectionNote}>
                        {(note) => <span class="rf-starters__headnote">{note()}</span>}
                      </Show>
                    </div>
                    <For each={matches().groups.get(section)}>
                      {(item) => {
                        const disabled = item.disabled && createMemo(item.disabled);
                        return (
                          <button
                            type="button"
                            class={
                              item.starter
                                ? 'rf-palette__item rf-starters__card'
                                : 'rf-palette__item'
                            }
                            data-file={item.icon === 'file'}
                            data-description={!!item.glyph}
                            aria-label={item.description ? item.label : undefined}
                            title={item.description ?? item.hint}
                            data-active={isActive(item)}
                            disabled={disabled?.()}
                            onPointerMove={() => {
                              if (document.activeElement === inputEl) highlight(item);
                            }}
                            onFocus={() => highlight(item)}
                            onClick={() => activatePaletteItem(item, props.onClose)}
                          >
                            {item.starter ? (
                              <StarterContent
                                preset={item.starter}
                                query={query()}
                                action={query().trim() ? item.enter : undefined}
                              />
                            ) : (
                              <>
                                <span class="rf-palette__item-ico" aria-hidden="true">
                                  {item.glyph ? (
                                    <span
                                      class="rf-starter-mark"
                                      style={{ color: item.glyph.color }}
                                    >
                                      {item.glyph.text}
                                    </span>
                                  ) : item.icon === 'file' ? (
                                    <FileGlyph name={item.label} />
                                  ) : (
                                    <Icon name={item.icon ?? 'terminal'} size={16} />
                                  )}
                                </span>
                                <span class="rf-palette__item-label">
                                  <span>{searchMatch(item.label, query())}</span>
                                </span>
                                {(item.hint || item.currentProject) && (
                                  <span class="rf-palette__item-hint">
                                    {item.hint && <span>{searchMatch(item.hint, query())}</span>}
                                    <Show when={item.currentProject}>
                                      <span class="rf-badge rf-badge--active">ACTIVE</span>
                                    </Show>
                                  </span>
                                )}
                              </>
                            )}
                          </button>
                        );
                      }}
                    </For>
                    <Show when={index() === 0 && controlsAfterFirstGroup()}>
                      <PaletteControls />
                    </Show>
                  </>
                )}
              </For>
              <Show when={matches().items.length === 0}>
                <p class="rf-palette__empty">Nothing matches “{query()}”.</p>
              </Show>
            </div>
          </div>
          <footer class="rf-palette__footer">
            <span>
              <kbd>↑</kbd>
              <kbd>↓</kbd> Navigate
            </span>
            <Show when={active() && !active()?.disabled?.()}>
              <span>
                <kbd>Enter</kbd>{' '}
                {active()?.enter ?? (active()?.icon === 'file' ? 'Open file' : 'Select')}
              </span>
            </Show>
            <span>
              <kbd>Esc</kbd> Close
            </span>
          </footer>
        </search>
      </dialog>
    </div>
  );
}
