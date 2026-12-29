/** Presets are the starter catalog. Runtime decides grouping (ADR-0165). */
import { NODE_PROCESS_IDENTITY } from '@riftydev/runtime-js/builtins/process-identity';
import { For, Show } from 'solid-js';
import { REPLACE_SCRATCH } from '../glue/project-display-name.ts';
import { type StarterGroup, groupForPreset } from '../glue/starter.ts';
import type { Preset } from '../presets.ts';
import { Icon } from './icons.tsx';
import { searchMatch } from './search-match.tsx';

const FALLBACK_GLYPH_COLOR = 'rgba(255,255,255,0.7)';
const NODE_RUNTIME_NOTE = `Node ${NODE_PROCESS_IDENTITY.versions.node.split('.')[0]} runtime`;
const GROUPS: ReadonlyArray<{ id: StarterGroup; label: string; note: string }> = [
  { id: 'frontend', label: 'FRONT-END', note: 'Browser preview' },
  { id: 'server', label: 'SERVER', note: NODE_RUNTIME_NOTE },
  { id: 'wasm', label: 'WASM', note: 'WASI preview1' },
];
const CATS: ReadonlyArray<{ id: 'all' | StarterGroup; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'frontend', label: 'Front-end' },
  { id: 'server', label: 'Server' },
  { id: 'wasm', label: 'Wasm' },
];

export function matchesStarter(p: Preset, query: string, cat: 'all' | StarterGroup) {
  return (
    !p.hidden &&
    (cat === 'all' || groupForPreset(p) === cat) &&
    (!query || `${p.label} ${p.id} ${p.blurb}`.toLowerCase().includes(query))
  );
}

export function starterGroups(presets: readonly Preset[]) {
  return GROUPS.map((group) => ({
    ...group,
    items: presets.filter((p) => groupForPreset(p) === group.id),
  })).filter((group) => group.items.length);
}

export function StarterContent(props: { preset: Preset; query?: string; action?: string }) {
  const p = props.preset;
  return (
    <>
      <span
        class="rf-starters__tile"
        style={{ color: p.glyph?.color ?? FALLBACK_GLYPH_COLOR }}
        aria-hidden="true"
      >
        {p.glyph?.text ?? p.label.slice(0, 1).toUpperCase()}
      </span>
      <span class="rf-starters__label">
        <span>{searchMatch(p.label, props.query)}</span>
        <Show when={props.action === REPLACE_SCRATCH}>
          <small>Replaces scratch</small>
        </Show>
      </span>
      <span class="rf-starters__blurb">{searchMatch(p.blurb, props.query)}</span>
      <Show
        when={p.setup === 'instant'}
        fallback={
          <span class="rf-starters__setup">
            <Icon name="box" size={11} /> npm install
          </span>
        }
      >
        <span class="rf-starters__setup" data-instant>
          instant boot
        </span>
      </Show>
      <Icon name="chevron-right" size={16} class="rf-starters__arrow" />
    </>
  );
}

export function StartersTab(props: {
  presets: readonly Preset[];
  action?(id: string): string;
  q: string;
  hasProjectMatches?: boolean;
  cat: 'all' | StarterGroup;
  ownerBlocked: boolean;
  onPick(id: string): void;
  onSearch(q: string): void;
  onCat(cat: 'all' | StarterGroup): void;
}) {
  const lq = (): string => props.q.trim().toLowerCase();
  const groups = () =>
    starterGroups(props.presets.filter((p) => matchesStarter(p, lq(), props.cat)));

  return (
    <div class="rf-starters" data-action="view-templates">
      <Show when={!lq()}>
        <div class="rf-starters__cats">
          <For
            each={CATS.filter(
              (c) => c.id === 'all' || props.presets.some((p) => matchesStarter(p, '', c.id)),
            )}
          >
            {(c) => (
              <button
                type="button"
                class="rf-starters__cat"
                data-active={props.cat === c.id}
                aria-pressed={props.cat === c.id}
                onClick={() => props.onCat(c.id)}
              >
                {c.label}
              </button>
            )}
          </For>
        </div>
      </Show>
      <div class="rf-starters__grid" data-testid="gallery" aria-label="Starters">
        <Show when={!groups().length && !props.hasProjectMatches}>
          <div class="rf-launcher__empty" aria-live="polite">
            <strong>No matching starters or projects</strong>
            <button type="button" class="rf-btn" onClick={() => props.onSearch('')}>
              Show all
            </button>
          </div>
        </Show>
        <For each={groups()}>
          {(group) => (
            <>
              <div class="rf-starters__head">
                <span class="rf-starters__headlabel">
                  {group.label}
                  {lq() && ' starters'}
                </span>
                <span class="rf-starters__headnote">{group.note}</span>
              </div>
              <For each={group.items}>
                {(p) => (
                  <button
                    type="button"
                    class="rf-starters__card"
                    data-preset={p.id}
                    data-setup={p.setup}
                    disabled={props.ownerBlocked}
                    onClick={() => props.onPick(p.id)}
                  >
                    <StarterContent
                      preset={p}
                      query={lq()}
                      action={lq() ? props.action?.(p.id) : undefined}
                    />
                  </button>
                )}
              </For>
            </>
          )}
        </For>
      </div>
    </div>
  );
}
