import type { CSSProperties } from 'react';
import { useProject } from './provider.tsx';

export interface RiftyPreviewProps {
  title?: string;
  className?: string;
  style?: CSSProperties;
}

export function RiftyPreview({ title = 'Project preview', className, style }: RiftyPreviewProps) {
  const preview = useProject()?.preview;
  if (!preview) return null;
  return (
    <iframe
      src={preview.url}
      title={title}
      className={className}
      style={{
        border: 'var(--rifty-preview-border, revert-layer)',
        background: 'var(--rifty-preview-background, revert-layer)',
        ...style,
      }}
    />
  );
}
