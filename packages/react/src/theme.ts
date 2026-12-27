import type { CSSProperties } from 'react';

// React clears a removed longhand without restoring an unchanged shorthand.
// Let React apply only host styles, then layer its normalized values over the theme.
export function themeRef(theme: { border: string; background?: string }, style?: CSSProperties) {
  return (node: HTMLElement | null) => {
    if (!node) return;
    const overrides: Record<string, string> = {};
    for (const key of Object.keys(style ?? {})) {
      if (!key.startsWith('border') && !key.startsWith('background')) continue;
      const value = node.style[key as keyof CSSStyleDeclaration];
      if (typeof value === 'string' && value) overrides[key] = value;
    }
    Object.assign(node.style, theme, overrides);
  };
}
