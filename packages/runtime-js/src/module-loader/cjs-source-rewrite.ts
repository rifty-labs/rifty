export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** `source` with `\u` escapes decoded: an escaped identifier names the same binding. */
function decodedNames(source: string): string {
  if (!source.includes('\\u')) return source;
  return source.replace(/\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/gu, (escape, braced, plain) => {
    const code = Number.parseInt((braced ?? plain) as string, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : escape;
  });
}

export function uniqueHelperName(
  sourceText: string,
  base: string,
  reserved: ReadonlySet<string> = new Set(),
): string {
  const source = decodedNames(sourceText);
  let candidate = base;
  let suffix = 0;
  while (reserved.has(candidate) || source.includes(candidate)) {
    suffix++;
    candidate = `${base}${suffix}`;
  }
  return candidate;
}

/**
 * A helper name exactly `length` characters long, absent from `source`: a
 * rewrite of an identifier that long keeps every column after it (Node's
 * frames point there).
 */
export function sameLengthHelperName(
  sourceText: string,
  length: number,
  reserved: ReadonlySet<string> = new Set(),
): string {
  const source = decodedNames(sourceText);
  for (let n = 0; ; n += 1) {
    const candidate = `$r${n.toString(36).padStart(length - 2, '0')}`;
    if (!reserved.has(candidate) && !source.includes(candidate)) return candidate;
  }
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
export const CHILD_GLOBALS =
  '{process,globalThis,global,performance,Performance,PerformanceEntry,PerformanceMark,PerformanceMeasure,PerformanceObserver,PerformanceObserverEntryList,PerformanceResourceTiming}';

export function cjsHelperNames(
  source: string,
  child: boolean,
): [string, string, string, ...string[]] {
  const dynamic = uniqueHelperName(source, '__riftyDynamicImport');
  const key = uniqueHelperName(source, '__riftyGlobalKey');
  const routed = sameLengthHelperName(source, 'Function'.length, new Set([dynamic, key]));
  // Line-one offsets are keyed by filename. Keep both wrappers the same width.
  const scope = child ? `,${CHILD_GLOBALS}` : ' '.repeat(CHILD_GLOBALS.length + 1);
  return [dynamic, routed, key, `Function${scope}`];
}
