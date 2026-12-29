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
