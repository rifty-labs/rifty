/** A `package.json` as Node 24.16.0's loader takes it: its outermost members, not all of its JSON. */
export type ExportsField =
  | string
  | { [key: string]: ExportsField | null }
  | readonly ExportsField[]
  | null;

export interface PackageJson {
  name?: string;
  version?: string;
  type?: string;
  main?: string;
  module?: string;
  exports?: ExportsField;
  imports?: ExportsField;
}

// Captured at load: a guest's later `JSON.parse` or decoder is none of these.
const jsonParse = JSON.parse;
const setPrototypeOf = Object.setPrototypeOf;
const utf8 = new TextDecoder('utf-8', { fatal: true });

// JSON white space, and no control character inside a string, nested or not.
const NESTED = /"(?:[ !#-[\]-\uffff]|\\.)*"|[{}[\]]|[^"{}[\]]+/y;
const NAME = /[ \t\n\r]*("(?:[ !#-[\]-\uffff]|\\.)*")[ \t\n\r]*:[ \t\n\r]*/y;
const VALUE = /"(?:[ !#-[\]-\uffff]|\\.)*"|[^\s"{}[\],:]+/y;
const NEXT = /[ \t\n\r]*([,}])/y;

/** The end of the object or array at `at`: what it holds is not looked at; -1, it has none. */
function nestedEnd(text: string, at: number): number {
  let open = '';
  NESTED.lastIndex = at;
  for (let token = NESTED.exec(text)?.[0]; token; token = NESTED.exec(text)?.[0]) {
    if (token === '{' || token === '[') open += token;
    else if (token === '}' || token === ']') {
      if (open.at(-1) !== (token === '}' ? '{' : '[')) return -1;
      open = open.slice(0, -1);
      if (open === '') return NESTED.lastIndex;
    }
  }
  return -1;
}

/** The outermost members of a text `JSON.parse` refused, each as written; undefined where Node refuses too. */
function outerMembers(text: string): Record<string, string> | undefined {
  const members = Object.create(null) as Record<string, string>;
  const start = /^[ \t\n\r]*\{/.exec(text);
  if (!start) return undefined;
  for (let at = start[0].length; ; ) {
    NAME.lastIndex = at;
    const name = NAME.exec(text)?.[1];
    if (name === undefined) return undefined;
    at = NAME.lastIndex;
    let end = -1;
    if (text[at] === '{' || text[at] === '[') end = nestedEnd(text, at);
    else {
      VALUE.lastIndex = at;
      if (VALUE.test(text)) end = VALUE.lastIndex;
    }
    if (end === -1) return undefined;
    members[name.slice(1, -1)] = text.slice(at, end);
    NEXT.lastIndex = end;
    const next = NEXT.exec(text)?.[1];
    if (next === undefined) return undefined;
    at = NEXT.lastIndex;
    // Node reads no further, but for the last character.
    if (next === '}') return /\}[ \t\n\r]*$/.test(text) ? members : undefined;
  }
}

function lenient(text: string): PackageJson | undefined {
  const members = outerMembers(text);
  if (members === undefined) return undefined;
  const read = Object.create(null) as Record<string, unknown>;
  for (const key of ['name', 'type', 'main', 'exports', 'imports']) {
    const written = members[key];
    if (written?.[0] === '"') {
      try {
        read[key] = jsonParse(written);
      } catch {
        // A `main` it cannot read is none.
        if (key !== 'main') return undefined;
      }
    } else if (written !== undefined && (key === 'name' || key === 'type')) return undefined;
  }
  // Node parses these two apart, where it asks for them: their own `SyntaxError`, there.
  for (const key of ['exports', 'imports']) {
    const written = members[key] ?? '';
    if (/^[{[]/.test(written))
      Object.defineProperty(read, key, { enumerable: true, get: () => jsonParse(written) });
  }
  return read;
}

/** Where Node reads the whole record: broken `exports` or `imports` throw, asked for or not. */
export function readWhole(pkg: Pick<PackageJson, 'exports' | 'imports'>): void {
  void [pkg.exports, pkg.imports];
}

/** Throws `ERR_INVALID_PACKAGE_CONFIG`; `importing` ends its message (` while importing …`). */
export function parsePackageConfig(bytes: Uint8Array, path: string, importing = ''): PackageJson {
  let config: PackageJson | undefined;
  try {
    const text = utf8.decode(bytes);
    try {
      config = jsonParse(text) as PackageJson;
    } catch {
      config = lenient(text);
    }
  } catch {
    // Not UTF-8: refused below.
  }
  const text = (value: unknown) => value === undefined || typeof value === 'string';
  if (
    typeof config === 'object' &&
    config !== null &&
    !Array.isArray(config) &&
    // Its own members: a guest's `Object.prototype.type` is none.
    setPrototypeOf(config, null) &&
    text(config.name) &&
    text(config.type)
  )
    return config;
  throw Object.assign(new Error(`Invalid package config ${path}${importing}.`), {
    code: 'ERR_INVALID_PACKAGE_CONFIG',
  });
}
