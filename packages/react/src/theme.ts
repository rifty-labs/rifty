import type { CSSProperties } from 'react';

// React clears a removed longhand without restoring an unchanged shorthand.
// Leave explicit shorthands to React. CSSOM can serialize even "none" as "".
export function themeRef(theme: { border: string; background?: string }, style?: CSSProperties) {
  return (node: HTMLElement | null) => {
    if (!node || style?.all?.trim()) return;
    for (const family of ['border', 'background'] as const) {
      const fallback = theme[family];
      if (!fallback || String(style?.[family] ?? '').trim()) continue;
      const overrides: Record<string, string> = {};
      for (const [key, value] of Object.entries(style ?? {})) {
        if (key === family || !key.startsWith(family)) continue;
        // A mixed border (e.g. borderTop: inherit) makes CSSOM lose the
        // numeric borderWidth shorthand even when the other sides still use it.
        if (key === 'borderWidth' && typeof value === 'number') {
          overrides[key] = `${value}px`;
          continue;
        }
        const css =
          typeof value === 'number' ? node.style[key as keyof CSSStyleDeclaration] : value;
        if (typeof css === 'string' && css.trim()) overrides[key] = css;
      }
      node.style[family] = fallback;
      Object.assign(node.style, overrides);
    }
  };
}
