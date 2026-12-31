import { primordials } from '@riftydev/io';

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

// Captured at load: reading a package.json calls no method a guest replaced.
const { ReflectApply, RegExpPrototypeExec: exec, StringPrototypeSlice: slice } = primordials;
const { assign, create, defineProperty, setPrototypeOf } = Object;
const NativeError = Error;
const isArray = Array.isArray;
const jsonParse = JSON.parse;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const decode = utf8.decode;

// JSON white space, and no control character inside a string, nested or not.
const NESTED = /"(?:[ !#-[\]-\uffff]|\\.)*"|[{}[\]]|[^"{}[\]]+/y;
const NAME = /[ \t\n\r]*("(?:[ !#-[\]-\uffff]|\\.)*")[ \t\n\r]*:[ \t\n\r]*/y;
const VALUE = /"(?:[ !#-[\]-\uffff]|\\.)*"|[^\s"{}[\],:]+/y;
const NEXT = /[ \t\n\r]*([,}])/y;

/** The end of the object or array at `at`: what it holds is not looked at; -1, it has none. */
function nestedEnd(text: string, at: number): number {
  let open = '';
  NESTED.lastIndex = at;
  for (let token = exec(NESTED, text)?.[0]; token; token = exec(NESTED, text)?.[0]) {
    if (token === '{' || token === '[') open += token;
    else if (token === '}' || token === ']') {
      if (open[open.length - 1] !== (token === '}' ? '{' : '[')) return -1;
      open = slice(open, 0, -1);
      if (open === '') return NESTED.lastIndex;
    }
  }
  return -1;
}

/** The outermost members of a text `JSON.parse` refused, each as written; undefined where Node refuses too. */
function outerMembers(text: string): Record<string, string> | undefined {
  const members = create(null) as Record<string, string>;
  const start = exec(/^[ \t\n\r]*\{/, text);
  if (!start) return undefined;
  for (let at = start[0].length; ; ) {
    NAME.lastIndex = at;
    const name = exec(NAME, text)?.[1];
    if (name === undefined) return undefined;
    at = NAME.lastIndex;
    let end = -1;
    if (at === text.length) return undefined;
    if (text[at] === '{' || text[at] === '[') end = nestedEnd(text, at);
    else {
      VALUE.lastIndex = at;
      if (exec(VALUE, text)) end = VALUE.lastIndex;
    }
    if (end === -1) return undefined;
    members[slice(name, 1, -1)] = slice(text, at, end);
    NEXT.lastIndex = end;
    const next = exec(NEXT, text)?.[1];
    if (next === undefined) return undefined;
    at = NEXT.lastIndex;
    // Node reads no further, but for the last character.
    if (next === '}') return exec(/\}[ \t\n\r]*$/, text) ? members : undefined;
  }
}

const READ = ['name', 'type', 'main', 'exports', 'imports'];

function lenient(text: string): PackageJson | undefined {
  const members = outerMembers(text);
  if (members === undefined) return undefined;
  const read = create(null) as Record<string, unknown>;
  for (let i = 0; i < READ.length; i++) {
    const key = READ[i] as string;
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
  for (let i = 3; i < READ.length; i++) {
    const key = READ[i] as string;
    const written = members[key];
    if (written?.[0] === '{' || written?.[0] === '[')
      defineProperty(read, key, {
        __proto__: null,
        enumerable: true,
        get: () => jsonParse(written),
      } as PropertyDescriptor);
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
    const text = ReflectApply(decode, utf8, [bytes]) as string;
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
    !isArray(config) &&
    // Its own members: a guest's `Object.prototype.type` is none.
    setPrototypeOf(config, null) &&
    text(config.name) &&
    text(config.type)
  )
    return config;
  throw assign(new NativeError(`Invalid package config ${path}${importing}.`), {
    code: 'ERR_INVALID_PACKAGE_CONFIG',
  });
}

export function pickMainEntry(pkg: PackageJson, useModuleField: boolean): string | null {
  if (pkg.main) return typeof pkg.main === 'string' ? pkg.main : null;
  if (useModuleField && pkg.module) return pkg.module;
  return null;
}

export function substituteStar(node: ExportsField, star: string): ExportsField {
  if (typeof node === 'string') return node.replace(/\*/g, star);
  if (Array.isArray(node))
    return node.map((n) => substituteStar(n, star)) as readonly ExportsField[];
  if (node === null || typeof node !== 'object') return node;
  const out: { [key: string]: ExportsField | null } = {};
  for (const [k, v] of Object.entries(node as { [key: string]: ExportsField | null })) {
    out[k] = v === null ? null : substituteStar(v, star);
  }
  return out;
}
