/** Opens the single project chooser (ADR-0165). */
import { Show } from 'solid-js';
import { SCRATCH_SUFFIX } from '../glue/project-display-name.ts';
import { Icon } from './icons.tsx';

export function ProjectSwitcherChip(props: {
  name: string;
  scratch?: boolean;
  glyph?: string;
  glyphColor?: string;
  dirty: boolean;
  onOpen(): void;
}) {
  return (
    <button
      type="button"
      class="rf-chip"
      data-action="open-launcher"
      data-dirty={props.dirty}
      title={`Open the project launcher · ${props.name}`}
      onClick={() => props.onOpen()}
    >
      <Show when={props.glyph}>
        <span style={{ color: props.glyphColor }} aria-hidden="true">
          {props.glyph}
        </span>
      </Show>
      <span class="rf-chip__name">
        <Show when={props.scratch && props.name.endsWith(SCRATCH_SUFFIX)} fallback={props.name}>
          {props.name.slice(0, -SCRATCH_SUFFIX.length)}
          <span class="rf-chip__scratch">{SCRATCH_SUFFIX}</span>
        </Show>
      </span>
      <Show when={props.dirty}>
        <span class="rf-chip__dot" aria-hidden="true" />
      </Show>
      <span class="rf-chip__chev" aria-hidden="true">
        <Icon name="chevron-down" size={15} />
      </span>
    </button>
  );
}
