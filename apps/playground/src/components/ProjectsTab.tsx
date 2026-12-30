/** Project rows and the active scratch share the launcher search (ADR-0747). */
import { For, Show, onCleanup } from 'solid-js';
import { scratchDisplayName } from '../glue/project-display-name.ts';
import type { ActiveId, Project, Scratch } from '../glue/project-index.ts';
import { Icon } from './icons.tsx';
import { moveMenuFocus } from './menu-keys.ts';
import { searchMatch } from './search-match.tsx';

export type RowAction = 'switch' | 'rename' | 'reset' | 'delete' | 'export';
type Glyph = { text: string; color: string; label: string; port: number };

function EditedAt(props: { value: string }) {
  const timestamp = () => Date.parse(props.value);
  return (
    <Show when={Number.isFinite(timestamp())} fallback={props.value}>
      <time datetime={props.value} title={props.value}>
        {new Date(timestamp()).toLocaleString(undefined, {
          dateStyle: 'medium',
          timeStyle: 'short',
        })}
      </time>
    </Show>
  );
}

export function ProjectsTab(props: {
  projects: readonly Project[];
  query?: string;
  inEditor?: boolean;
  scratch: Scratch | null;
  activeId: ActiveId;
  ownerBlocked: boolean;
  storage: 'opfs' | 'memory';
  storagePersisted?: boolean;
  menuFor: string | null;
  glyphFor(starter: string): Glyph;
  archiveBlocked?: boolean;
  onSwitch(id: ActiveId): void;
  onSave(): void;
  onMenu(id: string | null): void;
  onMenuAction(id: string, action: RowAction): void;
  onNewFromStarter(): void;
  onResetSandbox(): void;
}) {
  const scratchActive = (): boolean => props.activeId === 'scratch';
  const scratchAction = () =>
    !scratchActive() ? 'Switch to' : props.inEditor ? 'Return to editor' : 'Open';
  const storeLabel = (): string => (props.storage === 'opfs' ? 'OPFS' : 'memory');

  return (
    <div class="rf-projects">
      <Show when={props.scratch}>
        <div class="rf-projects__label">Scratch project</div>
      </Show>
      <Show when={props.scratch} keyed>
        {(sc) => {
          const g = props.glyphFor(sc.starter);
          return (
            <div class="rf-scratch" data-active={scratchActive()}>
              <span class="rf-scratch__tile" style={{ color: g.color }} aria-hidden="true">
                {g.text}
              </span>
              <div class="rf-scratch__body">
                <div class="rf-scratch__title">
                  <span>{searchMatch(scratchDisplayName(g.label), props.query)}</span>
                  <Show when={sc.dirty}>
                    <span class="rf-scratch__dot" aria-hidden="true" />
                  </Show>
                </div>
                <div class="rf-scratch__sub">
                  <span>
                    {sc.dirty
                      ? 'edited just now · not yet saved'
                      : 'Replaced when you choose another starter.'}
                  </span>
                  <Show when={scratchActive()}>
                    <span class="rf-badge rf-badge--active">ACTIVE</span>
                  </Show>
                </div>
              </div>
              <Show when={scratchActive()}>
                <button
                  type="button"
                  class="rf-btn rf-btn--outline"
                  data-action="save-scratch"
                  disabled={props.ownerBlocked}
                  onClick={() => props.onSave()}
                >
                  Save as project
                </button>
              </Show>
              <button
                type="button"
                title={scratchAction()}
                class="rf-btn rf-project-open"
                classList={{ 'rf-btn--lime': scratchActive() }}
                disabled={props.ownerBlocked}
                onClick={() => props.onSwitch('scratch')}
              >
                {scratchAction()} <Icon name="corner-down-left" size={15} />
              </button>
            </div>
          );
        }}
      </Show>

      <Show when={props.projects.length}>
        <div class="rf-projects__label">
          Saved projects<Show when={props.query}> · {props.projects.length}</Show>
        </div>
      </Show>

      <div class="rf-projects__grid">
        <For each={props.projects}>
          {(p) => {
            let trigger!: HTMLButtonElement;
            const g = props.glyphFor(p.starter);
            const active = (): boolean => props.activeId === p.id;
            const showReturn = () => active() && props.inEditor && !props.ownerBlocked;
            return (
              // a11y: the card surface is clickable yet nests its own <button>s (ellipsis menu + row-menu items), so a real <button> would be invalid; role=button + tabindex + keydown is the accessible equivalent (useSemanticElements off for this file, biome.json override — same as FileExplorer/Splitter).
              <div
                class="rf-pcard"
                role={props.ownerBlocked ? undefined : 'button'}
                aria-label={p.name}
                tabIndex={props.ownerBlocked ? -1 : 0}
                data-switch-disabled={props.ownerBlocked}
                data-project={p.id}
                data-active={active()}
                aria-current={active() ? 'true' : undefined}
                onClick={() => {
                  if (!props.ownerBlocked) props.onSwitch(p.id);
                }}
                onKeyDown={(e) => {
                  if (
                    e.target === e.currentTarget &&
                    !props.ownerBlocked &&
                    (e.key === 'Enter' || e.key === ' ')
                  ) {
                    e.preventDefault();
                    props.onSwitch(p.id);
                  }
                }}
              >
                <div class="rf-pcard__row1">
                  <span class="rf-pcard__tile" style={{ color: g.color }} aria-hidden="true">
                    {g.text}
                  </span>
                  <span class="rf-pcard__name" title={p.name}>
                    {searchMatch(p.name, props.query)}
                  </span>
                  <button
                    ref={trigger}
                    type="button"
                    class="rf-pcard__menu"
                    aria-label="Project actions"
                    aria-expanded={props.menuFor === p.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onMenu(props.menuFor === p.id ? null : p.id);
                    }}
                  >
                    <Icon name="ellipsis" size={19} />
                  </button>
                </div>
                <div class="rf-pcard__meta">
                  <span>
                    {searchMatch(g.label, props.query)}
                    {g.port ? ` · Port ${g.port}` : ''}
                  </span>
                  <Show when={active()}>
                    <span class="rf-badge rf-badge--active" title="Active project">
                      ACTIVE
                    </span>
                  </Show>
                </div>
                <Show when={showReturn()}>
                  <span class="rf-pcard__return rf-btn rf-btn--lime rf-project-open">
                    Return to editor <Icon name="corner-down-left" size={15} />
                  </span>
                </Show>
                <div class="rf-pcard__foot">
                  <span class="rf-pcard__edited">
                    <Icon name="clock" size={14} /> <EditedAt value={p.editedAt} />
                  </span>
                  <span class="rf-pcard__location">
                    <span
                      class="rf-pcard__store"
                      data-tone={props.storage === 'opfs' && props.storagePersisted ? 'ok' : 'warn'}
                      title={
                        props.storage !== 'opfs'
                          ? 'Files are kept in this session only'
                          : props.storagePersisted
                            ? 'Persistent storage in this browser'
                            : 'Browser storage may be cleared when disk space runs low'
                      }
                    >
                      <Icon name="database" size={14} /> {storeLabel()}
                    </span>
                    <span aria-hidden="true">·</span>
                    {props.storage === 'opfs' ? 'This browser' : 'This session'}
                  </span>
                </div>
                <Show when={props.menuFor === p.id}>
                  <div
                    class="rf-rowmenu rf-projects__rowmenu"
                    role="group"
                    aria-label={`Actions for ${p.name}`}
                    ref={(el) => {
                      queueMicrotask(() => {
                        if (!el.isConnected) return;
                        el.scrollIntoView({ block: 'nearest' });
                        el.querySelector<HTMLButtonElement>('button:enabled')?.focus();
                      });
                      onCleanup(() => {
                        if (el.contains(document.activeElement))
                          trigger.focus({ preventScroll: true });
                      });
                    }}
                    onKeyDown={moveMenuFocus}
                    onFocusOut={(event) => {
                      const next = event.relatedTarget;
                      if (
                        next instanceof Node &&
                        next !== trigger &&
                        !event.currentTarget.contains(next)
                      )
                        props.onMenu(null);
                    }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Show when={!active() || !props.inEditor}>
                      <button
                        type="button"
                        class="rf-rowmenu__item"
                        disabled={props.ownerBlocked}
                        onClick={() => props.onMenuAction(p.id, 'switch')}
                      >
                        <Icon name={active() ? 'code' : 'play'} size={14} />{' '}
                        {active() ? 'Return to editor' : 'Switch to project'}
                      </button>
                    </Show>
                    <button
                      type="button"
                      class="rf-rowmenu__item"
                      onClick={() => props.onMenuAction(p.id, 'rename')}
                    >
                      <Icon name="pencil-to-square" size={13} /> Rename…
                    </button>
                    <Show
                      when={active()}
                      fallback={
                        <span
                          class="rf-rowmenu__item"
                          data-disabled="true"
                          aria-disabled="true"
                          title="Direct export of a closed project is unavailable. Open this project to export its files."
                        >
                          <Icon name="file-arrow-down" size={15} /> Export archive
                          <span class="rf-pill rf-pill--soon">soon</span>
                        </span>
                      }
                    >
                      <button
                        type="button"
                        class="rf-rowmenu__item"
                        aria-label="Export archive"
                        disabled={props.archiveBlocked || props.ownerBlocked}
                        title={
                          props.ownerBlocked
                            ? 'Export is unavailable until the workspace is ready.'
                            : props.archiveBlocked
                              ? 'Stop the separate server in Terminal before exporting.'
                              : 'Download the current workspace'
                        }
                        onClick={() => props.onMenuAction(p.id, 'export')}
                      >
                        <Icon name="file-arrow-down" size={15} />
                        <span>
                          Export archive
                          <Show when={props.archiveBlocked && !props.ownerBlocked}>
                            <small>Stop the server in Terminal</small>
                          </Show>
                        </span>
                      </button>
                    </Show>
                    <div class="rf-rowmenu__divider" />
                    <button
                      type="button"
                      class="rf-rowmenu__item rf-rowmenu__item--warn"
                      onClick={() => props.onMenuAction(p.id, 'reset')}
                    >
                      <Icon name="history" size={15} /> Reset to starter…
                    </button>
                    <button
                      type="button"
                      class="rf-rowmenu__item rf-rowmenu__item--danger"
                      onClick={() => props.onMenuAction(p.id, 'delete')}
                    >
                      <Icon name="trash-bin" size={13} /> Delete
                    </button>
                  </div>
                </Show>
              </div>
            );
          }}
        </For>
        <Show when={!props.query}>
          <button
            type="button"
            class="rf-pcard rf-pcard--new"
            onClick={() => props.onNewFromStarter()}
          >
            <Icon name="plus" size={16} /> New from starter
          </button>
        </Show>
      </div>
      <Show when={!props.query}>
        <details class="rf-projects__storage">
          <summary>
            <Icon name="chevron-right" size={15} /> Manage browser data
          </summary>
          <div class="rf-projects__toolbar">
            <button
              type="button"
              class="rf-btn rf-btn--danger-outline"
              data-action="reset-browser-sandbox"
              aria-describedby="rf-reset-effect"
              title="Delete browser sandbox state and reload"
              onClick={() => props.onResetSandbox()}
            >
              <Icon name="trash-bin" size={14} /> Reset sandbox
            </button>
            <span id="rf-reset-effect">Deletes all projects and packages in this browser.</span>
          </div>
        </details>
      </Show>
    </div>
  );
}
