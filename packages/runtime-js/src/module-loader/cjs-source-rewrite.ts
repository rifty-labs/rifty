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
const aliases = '{process,globalThis,global}';
export const CHILD_GLOBALS = '{process,globalThis,global,CompressionStream,DecompressionStream}';

export function cjsHelperNames(
  source: string,
  child: boolean,
): [string, string, string, ...string[]] {
  let dynamic = uniqueHelperName(source, '__riftyDynamicImport');
  let key = uniqueHelperName(source, '__riftyGlobalKey');
  // Parent and child share one line-one offset per filename. Only modules
  // naming compression constructors need a wider prefix in both factories.
  const globals = /(?:C|Dec)ompressionStream/.test(decodedNames(source)) ? CHILD_GLOBALS : aliases;
  if (child) {
    const width = dynamic.length + key.length - aliases.length - 1;
    dynamic = sameLengthHelperName(source, Math.floor(width / 2));
    key = sameLengthHelperName(source, width - dynamic.length, new Set([dynamic]));
  }
  const routed = sameLengthHelperName(source, 'Function'.length, new Set([dynamic, key]));
  const names: [string, string, string, ...string[]] = [dynamic, routed, key, 'Function'];
  if (child) names.push(globals);
  else names[3] += ' '.repeat(globals.length - aliases.length);
  return names;
}
