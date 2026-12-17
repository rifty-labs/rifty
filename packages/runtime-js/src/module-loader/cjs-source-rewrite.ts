export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface SourceHelperNames {
  unique(base: string): string;
  sameLength(length: number): string;
}

/** `source` with `\u` escapes decoded: an escaped identifier names the same binding. */
function decodedNames(source: string): string {
  if (!source.includes('\\u')) return source;
  return source.replace(/\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/gu, (escape, braced, plain) => {
    const code = Number.parseInt((braced ?? plain) as string, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : escape;
  });
}

/**
 * Decodes `\u` escapes in `sourceText` once for picking collision-free helper
 * names. Callers must drop the returned handle after picking names so the
 * decoded source is not retained past compilation.
 */
export function createSourceHelperNames(sourceText: string): SourceHelperNames {
  const source = decodedNames(sourceText);
  const used = new Set<string>();
  return {
    unique(base: string): string {
      let candidate = base;
      let suffix = 0;
      while (used.has(candidate) || source.includes(candidate)) {
        suffix++;
        candidate = `${base}${suffix}`;
      }
      used.add(candidate);
      return candidate;
    },
    /**
     * A helper name exactly `length` characters long, absent from `source`: a
     * rewrite of an identifier that long keeps every column after it (Node's
     * frames point there).
     */
    sameLength(length: number): string {
      for (let n = 0; ; n += 1) {
        const candidate = `$r${n.toString(36).padStart(length - 2, '0')}`;
        if (!used.has(candidate) && !source.includes(candidate)) {
          used.add(candidate);
          return candidate;
        }
      }
    },
  };
}

export function applyEdits(source: string, edits: readonly Edit[]): string {
  let out = '';
  let pos = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
    out += source.slice(pos, edit.start);
    out += edit.text;
    pos = edit.end;
  }
  return out + source.slice(pos);
}

// Both compilers close over the child's own aliases outside the guest body.
export const CHILD_GLOBALS = '{process,globalThis,global}';

export function cjsHelperNames(
  source: string,
  child: boolean,
): [string, string, string, ...string[]] {
  const helperNames = createSourceHelperNames(source);
  let dynamic = helperNames.unique('__riftyDynamicImport');
  let key = helperNames.unique('__riftyGlobalKey');
  // CJS line-one offsets are keyed by filename. Fit the extra parameter within
  // the original prefix and keep the rewritten Function identifier eight columns.
  if (child) {
    const width = dynamic.length + key.length - CHILD_GLOBALS.length - 1;
    dynamic = helperNames.sameLength(Math.floor(width / 2));
    key = helperNames.sameLength(width - dynamic.length);
  }
  const routed = helperNames.sameLength('Function'.length);
  const names: [string, string, string, ...string[]] = [dynamic, routed, key, 'Function'];
  if (child) names.push(CHILD_GLOBALS);
  return names;
}
