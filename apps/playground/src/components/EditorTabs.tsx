/**
 * Editor tab strip (ADR-0075). Presentational: editor tabs render a dirty dot +
 * close affordance; state lives in {@link ./editor-tab-state.ts}.
 */
import { For, Show, createMemo } from 'solid-js';
import type { EditorTab } from '../glue/editor-tabs.ts';
import { FileGlyph } from './FileGlyph.tsx';
import { followActiveTab } from './active-tab.ts';
import { Icon } from './icons.tsx';

function PreviewTabAction(props: { open(): void }) {
  return (
    <button
      type="button"
      class="rf-tab-action"
      aria-label="Open preview in new tab"
      title="Open preview in new tab"
      onClick={() => props.open()}
    >
      <Icon name="external-link" size={14} />
      <span>Preview in new tab</span>
    </button>
  );
}

interface EditorSelection {
  tabs: EditorTab[];
  activeId: string;
  onSelect(id: string): void;
}

export function EditorSwitcher(props: EditorSelection) {
  const repeated = createMemo(() => {
    const names = new Set<string>();
    const duplicates = new Set<string>();
    for (const tab of props.tabs) {
      if (names.has(tab.title)) duplicates.add(tab.title);
      names.add(tab.title);
    }
    return duplicates;
  });

  return (
    <Show when={props.tabs.length > 1}>
      <span class="rf-switcher rf-tab-picker" title={`All ${props.tabs.length} tabs`}>
        <select
          aria-label="Switch editor"
          value={props.activeId}
          onChange={(e) => props.onSelect(e.currentTarget.value)}
        >
          <For each={props.tabs}>
            {(tab) => (
              <option value={tab.id} title={tab.path}>
                {repeated().has(tab.title) ? `${tab.title} · ${tab.path}` : tab.title}
              </option>
            )}
          </For>
        </select>
        <span aria-hidden="true">All {props.tabs.length} tabs</span>
        <Icon name="chevron-down" class="rf-switcher__arrow" size={15} />
      </span>
    </Show>
  );
}

export function EditorTabs(
  props: EditorSelection & {
    pickerInToolbar?: boolean;
    onClose(id: string): void;
    previewUrl?: string;
    onOpenPreviewTab?(): void;
    persistenceAtRisk?: boolean;
  },
) {
  const canOpenPreview = () => Boolean(props.previewUrl && props.onOpenPreviewTab);
  const persistenceAtRisk = (tab: EditorTab): boolean =>
    tab.kind === 'file' && props.persistenceAtRisk === true;
  function navigate(event: KeyboardEvent & { currentTarget: HTMLDivElement }, index: number) {
    if (event.target !== event.currentTarget) return;
    const n = props.tabs.length;
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % n;
    else if (event.key === 'ArrowLeft') next = (index + n - 1) % n;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = n - 1;
    else if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    const tab = props.tabs[next];
    const strip = event.currentTarget.parentElement;
    if (tab) props.onSelect(tab.id);
    strip?.querySelector<HTMLElement>('[aria-selected=true]')?.focus();
  }

  return (
    <div class="rf-tabsbar">
      <div
        class="rf-tabs"
        ref={(el) =>
          followActiveTab(
            el,
            () => props.activeId,
            () => props.tabs.length,
          )
        }
        role="tablist"
        aria-label="Open editors"
      >
        <For each={props.tabs}>
          {(tab, index) => (
            <div
              class="rf-tab"
              role="tab"
              tabIndex={props.activeId === tab.id ? 0 : -1}
              data-tab={tab.kind}
              title={tab.path}
              data-active={props.activeId === tab.id}
              data-dirty={tab.dirty}
              data-persistence-risk={persistenceAtRisk(tab)}
              aria-selected={props.activeId === tab.id}
              onClick={() => props.onSelect(tab.id)}
              onKeyDown={(e) => navigate(e, index())}
              onAuxClick={(e) => {
                // Middle-click closes editor tabs (VSCode parity).
                if (e.button === 1) {
                  e.preventDefault();
                  props.onClose(tab.id);
                }
              }}
            >
              <FileGlyph name={tab.path} />
              <span class="rf-tab__dot" data-dirty={tab.dirty} aria-hidden="true" />
              <Show when={persistenceAtRisk(tab)}>
                <span
                  class="rf-tab__persistence-risk"
                  aria-label="Workspace persistence at risk"
                  title="Workspace persistence failed; retry before closing this tab"
                >
                  !
                </span>
              </Show>
              <span class="rf-tab__label">{tab.title}</span>
              <button
                type="button"
                class="rf-tab__close"
                tabIndex={props.activeId === tab.id ? 0 : -1}
                aria-label={`Close ${tab.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onClose(tab.id);
                }}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          )}
        </For>
      </div>
      <Show when={!props.pickerInToolbar}>
        <EditorSwitcher tabs={props.tabs} activeId={props.activeId} onSelect={props.onSelect} />
      </Show>
      {canOpenPreview() && (
        <div class="rf-tabs__actions">
          <PreviewTabAction open={() => props.onOpenPreviewTab?.()} />
        </div>
      )}
    </div>
  );
}
