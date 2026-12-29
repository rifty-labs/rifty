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
export function RevealFile(props: { path: string; depth: number; onReveal(): void }) {
  const label = () => `Reveal ${props.path} in Files`;
  const parts = () => props.path.split('/');
  return (
    <button
      type="button"
      class="rf-reveal-file"
      aria-label={label()}
      title={label()}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey) return;
        event.stopPropagation();
        props.onReveal();
      }}
    >
      <small>Open</small>
      <FileGlyph name={props.path} />
      <span id="rf-active-path">
        <bdi dir="ltr">
          <span>{parts().slice(props.depth, -1).join('/')}/</span>
          <span>{parts().at(-1)}</span>
        </bdi>
      </span>
      <span>Reveal</span>
    </button>
  );
}
