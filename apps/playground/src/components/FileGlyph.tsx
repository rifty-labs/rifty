import { fileCategory } from '../glue/file-tree.ts';
import { Icon, type IconName } from './icons.tsx';

const shapes: Record<string, IconName> = {
  json: 'braces',
  css: 'hash',
  html: 'code',
  md: 'file-text',
  jsx: 'code',
};

export function FileGlyph(props: { name: string }) {
  const category = () => fileCategory(props.name);
  return (
    <span class="rf-file-glyph" data-cat={category()} aria-hidden="true">
      {category() === 'js' || category() === 'ts' ? (
        category().toUpperCase()
      ) : (
        <Icon
          name={shapes[category()] ?? (props.name.endsWith('.gitignore') ? 'branch' : 'file')}
          size={16}
        />
      )}
    </span>
  );
}

/** The active tab can point inside a deliberately collapsed directory. */
export function RevealFile(props: { path: string; onReveal(): void }) {
  const label = () => `Reveal ${props.path} in Files`;
  return (
    <button
      type="button"
      class="rf-reveal-file"
      aria-label={label()}
      title={label()}
      onClick={props.onReveal}
    >
      <span>Current file</span>
      <FileGlyph name={props.path} />
      <span id="rf-active-path">{props.path}</span>
      <span>Reveal</span>
    </button>
  );
}
