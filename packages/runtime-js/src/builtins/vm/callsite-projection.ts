/**
 * ADR-0450 CallSite projection: a CallSite whose `sourceURL` is an offset identity
 * (`rifty-vm://<line>/<column>/<file>[/<own name>][#<context script>]`) is handed out as a Proxy with
 * Node's positions. One of a loaded module (ADR-0638) gets methods of its own that give the module's
 * file and columns. The realm stack hook owner applies both (`internal/error-stack-hook.ts`),
 * `script-offsets.ts` mints the identities.
 */
import { runtimeProxy } from '../../internal/proxy-identity.ts';

interface CallSiteLike {
  getFileName(): unknown;
  getScriptNameOrSourceURL(): unknown;
  isEval(): boolean;
  getLineNumber(): number | null;
  getColumnNumber(): number | null;
  getEnclosingLineNumber(): number | null;
  getEnclosingColumnNumber(): number | null;
  getFunctionName(): string | null;
  getFunction(): unknown;
  getMethodName(): string | null;
  getEvalOrigin(): string | undefined;
  getTypeName(): string | null;
  isToplevel(): boolean;
  isConstructor(): boolean;
  toString(): string;
}

interface ScriptIdentity {
  readonly url: string;
  readonly filename: string;
  /** Rendered name: the script's own `sourceURL`, else the filename. */
  readonly name: string;
  /** Line/column getters and rendering; V8 drops them under an own `sourceURL`. */
  readonly lineOffset: number;
  readonly columnOffset: number;
  /** Enclosing getters; V8 keeps them under an own `sourceURL`. */
  readonly enclosingLineOffset: number;
  readonly enclosingColumnOffset: number;
  /** A context script: its global is a proxy, its text has names of rifty's. */
  readonly context: boolean;
}

export const SCHEME = 'rifty-vm://';
const IDENTITY_RE =
  /^rifty-vm:\/\/(-?\d+)\/(-?\d+)\/([A-Za-z0-9._%-]*)(?:\/([A-Za-z0-9._%-]+))?(?:~\d+)?(?:#(\d+))?$/;

/** A script's identity inside an eval origin. */
const IDENTITY_IN_ORIGIN_RE = /rifty-vm:\/\/[^\s,)]*/g;

/** `Object.eval [as name] (`, `new eval (`. */
const EVAL_HEAD_RE = /^(.*(?:\.|new ))eval(?: \[as (.+)\])? \($/;

const projectedSites = new WeakSet<object>();
// Captured: a guest's `WeakSet` / `bind` must not reach a hooked `.stack` read.
const apply = Reflect.apply;
const WeakSetPrototypeHas = WeakSet.prototype.has;
const WeakSetPrototypeAdd = WeakSet.prototype.add;
const FunctionPrototypeBind = Function.prototype.bind;
const ReflectGet = Reflect.get;
const ReflectDefineProperty = Reflect.defineProperty;
const ReflectOwnKeys = Reflect.ownKeys;
const ReflectGetPrototypeOf = Reflect.getPrototypeOf;
const ReflectGetOwnPropertyDescriptor = Reflect.getOwnPropertyDescriptor;
const ArrayIsArray = Array.isArray;
const StringCtor = String;
const NumberCtor = Number;
const NumberParseInt = Number.parseInt;
const StringFromCharCode = String.fromCharCode;
const StringPrototypeLastIndexOf = String.prototype.lastIndexOf;
const StringPrototypeSlice = String.prototype.slice;
const StringPrototypeIncludes = String.prototype.includes;
const StringPrototypeReplace = String.prototype.replace;
const StringPrototypeStartsWith = String.prototype.startsWith;
const StringPrototypeCharCodeAt = String.prototype.charCodeAt;
const StringPrototypeToUpperCase = String.prototype.toUpperCase;
const StringPrototypePadStart = String.prototype.padStart;
const NumberPrototypeToString = Number.prototype.toString;
const RegExpPrototypeExec = RegExp.prototype.exec;
const HEX_RE = /^[0-9A-F]+$/;

/** `[line, column, moved right by]…` of one script, in order: a line's first entry starts its shift. */
type ColumnShifts = Int32Array;
/** The source's column for one of the compiled text; both from 1. */
export type SourceColumn = (line: number, column: number) => number;
/** Rewritten scripts by `sourceURL`, one per compilation (`ownScriptURL`). */
export type ShiftedScripts = Map<string, SourceColumn>;
/** Modules the loader compiled, by `sourceURL`: Node's `getFileName()`, for an ES module its URL. */
export type ModuleFiles = Map<string, string>;
const MapPrototypeGet = Map.prototype.get;

/**
 * Where rifty's own scripts are: an address of its host's, which no program sees. Loaded as files, never
 * compiled from a string: code a program gives to `eval` or `Function` may name itself so too (F10).
 */
const OWN_SCRIPT = /^(?:https?:|blob:|<isolated-vm>$)|rifty-isolate-guest\.js$/;
/** What a stack names them, as Node's own source: its frame filters know it. */
export const OWN_FILE = 'node:internal/rifty';

export function sourceColumn(shifts: ColumnShifts, line: number, column: number): number {
  let low = 0;
  let high = shifts.length / 3;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const at = shifts[mid * 3] as number;
    if (at < line || (at === line && (shifts[mid * 3 + 1] as number) <= column)) low = mid + 1;
    else high = mid;
  }
  const own =
    low > 0 && shifts[(low - 1) * 3] === line
      ? column - (shifts[(low - 1) * 3 + 2] as number)
      : column;
  if (shifts[low * 3] !== line) return own;
  // Inside inserted text: the source it stands before.
  const next = (shifts[low * 3 + 1] as number) - (shifts[low * 3 + 2] as number);
  return own < next ? own : next;
}

/**
 * Defined on V8's own CallSite, not a Proxy: the locked `CallSite.prototype` methods and
 * `structuredClone` still take it, and what a program puts on it stays.
 */
function defineMethods(site: CallSiteLike, methods: Partial<CallSiteLike>): void {
  const keys = ReflectOwnKeys(methods);
  for (let index = 0; index < keys.length; index++)
    ReflectDefineProperty(
      site,
      keys[index] as PropertyKey,
      {
        __proto__: null,
        value: methods[keys[index] as keyof CallSiteLike],
        writable: false,
        enumerable: false,
        configurable: true,
      } as PropertyDescriptor,
    );
}

// CallSite natives check their receiver: bind them to the real CallSite.
function targetMember(target: CallSiteLike, key: PropertyKey): unknown {
  const value: unknown = ReflectGet(target, key, target);
  return typeof value === 'function' && key !== 'constructor'
    ? apply(FunctionPrototypeBind, value, [target])
    : value;
}

/** The name of the function the loader reads an export through (`esm-declaration-plan.ts`): Node has none. */
export const EXPORT_READ = 'rifty:export';

/** V8 names a nameless function of `eval` code, as the loader's is, `eval`. */
function isNameless(site: CallSiteLike, name: string | null): boolean {
  if (name !== 'eval' || site.getMethodName() === 'eval') return false;
  // V8 hands out a sloppy function: only there may one be declared under this name.
  const fn = site.getFunction();
  return typeof fn !== 'function' || ReflectGetOwnPropertyDescriptor(fn, 'name')?.value !== 'eval';
}

/** A script Node runs as itself: its file, and the name a stack gives it, its own `sourceURL` if it has one. */
interface ScriptFile {
  readonly file: string;
  readonly name: string;
}

const OWN: ScriptFile = { file: OWN_FILE, name: OWN_FILE };

/**
 * Of a module, of a `vm` script without offsets, or of rifty's own; none: another's code, or a script to
 * project by identity.
 */
function fileOf(site: CallSiteLike, modules: ModuleFiles, url: string): ScriptFile | undefined {
  const file = apply(MapPrototypeGet, modules, [url]) as string | undefined;
  if (file !== undefined) return { file, name: file };
  const identity = parseIdentity(url);
  if (identity === undefined)
    return site.isEval() || apply(RegExpPrototypeExec, OWN_SCRIPT, [url]) === null
      ? undefined
      : OWN;
  if (identity.context) return undefined;
  if (identity.enclosingLineOffset !== 0 || identity.enclosingColumnOffset !== 0) return undefined;
  return { file: identity.filename, name: identity.name };
}

/** V8's text of a frame at `url`, the script's `sourceURL`, with the name and the column of its source. */
function frameText(
  site: CallSiteLike,
  text: string,
  url: string,
  columnOf: SourceColumn | undefined,
  script: ScriptFile | undefined,
): string {
  const line = site.getLineNumber();
  const column = site.getColumnNumber();
  const place = `${url}:${line}:${column}`;
  const at = apply(StringPrototypeLastIndexOf, text, [place]) as number;
  if (at < 0) return text;
  const name = script === undefined ? url : script.name || '<anonymous>';
  const own = `${name}:${line}:${sourceOf(columnOf, line, column)}`;
  const head = apply(StringPrototypeSlice, text, [0, at]) as string;
  const end = apply(StringPrototypeSlice, text, [at + place.length]);
  if (script === undefined || !isNameless(site, site.getFunctionName()))
    return `${head}${own}${end}`;
  const named = apply(RegExpPrototypeExec, EVAL_HEAD_RE, [head]) as RegExpExecArray | null;
  if (named) return `${named[1]}${named[2] ?? '<anonymous>'} (${own}${end}`;
  return `${apply(StringPrototypeStartsWith, head, ['async ']) ? 'async ' : ''}${own}`;
}

const sourceOf = (
  columnOf: SourceColumn | undefined,
  line: number | null,
  column: number | null,
): number | null =>
  columnOf !== undefined && typeof line === 'number' && typeof column === 'number'
    ? columnOf(line, column)
    : column;

/** A rewritten script's frame with its source's columns; one of `script` as Node's, not `eval` code. */
function placeSite(
  site: CallSiteLike,
  url: string,
  columnOf: SourceColumn | undefined,
  script: ScriptFile | undefined,
): void {
  const { toString } = site;
  const column = sourceOf(columnOf, site.getLineNumber(), site.getColumnNumber());
  const enclosing = sourceOf(
    columnOf,
    site.getEnclosingLineNumber(),
    site.getEnclosingColumnNumber(),
  );
  const text = frameText(site, StringCtor(apply(toString, site, [])), url, columnOf, script);
  const methods: Partial<CallSiteLike> = {
    getColumnNumber: () => column,
    getEnclosingColumnNumber: () => enclosing,
    toString: () => text,
  };
  if (script !== undefined) {
    const name = site.getFunctionName();
    const own = name === 'Object.<anonymous>' || isNameless(site, name) ? null : name;
    methods.getFileName = () => script.file;
    methods.getScriptNameOrSourceURL = () => script.name;
    methods.isEval = () => false;
    methods.getEvalOrigin = () => undefined;
    methods.getFunctionName = () => own;
  }
  defineMethods(site, methods);
}

/**
 * A trace with every offset-identity CallSite, and each of `modules`, handed out as its projection,
 * and without the frames of the loader's own functions.
 */
export function projectTrace(
  trace: unknown,
  shifted: ShiftedScripts,
  modules: ModuleFiles,
): unknown {
  if (!ArrayIsArray(trace)) return trace;
  const projected: unknown[] = [];
  let same = true;
  for (let index = 0; index < trace.length; index++) {
    const site: unknown = trace[index];
    const next = projectCallSite(site, shifted, modules);
    if (next !== site) same = false;
    if (next !== undefined) append(projected, next);
  }
  return same ? trace : projected;
}

/** The lines of `projectTrace`'s frames, none handed out: what `err.stack` costs. */
export function traceText(
  trace: readonly unknown[],
  shifted: ShiftedScripts,
  modules: ModuleFiles,
): string {
  let text = '';
  const { length } = trace;
  for (let index = 0; index < length; index++) {
    const site = trace[index];
    const url = nativeURL(site);
    const script = typeof url === 'string' ? fileOf(site as CallSiteLike, modules, url) : undefined;
    let line: string;
    // As `join` writes a trace a program made up.
    if (site === undefined || site === null) line = '';
    else if (script === undefined) line = `${projectCallSite(site, shifted, modules)}`;
    else if (isExportRead(site as CallSiteLike, script)) continue;
    else {
      const columnOf = apply(MapPrototypeGet, shifted, [url]) as SourceColumn | undefined;
      line = frameText(site as CallSiteLike, StringCtor(site), url as string, columnOf, script);
    }
    text += `\n    at ${line}`;
  }
  return text;
}

const isExportRead = (site: CallSiteLike, script: ScriptFile | undefined): boolean =>
  script !== undefined && site.getFunctionName() === EXPORT_READ;

// Defined, not assigned: no guest `Array.prototype` setter.
function append(list: unknown[], value: unknown): void {
  ReflectDefineProperty(list, list.length, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  } as PropertyDescriptor);
}

/** The `sourceURL` of V8's own CallSite not projected yet; `null` for anything else. */
function nativeURL(site: unknown): string | null | undefined {
  if (
    typeof site !== 'object' ||
    site === null ||
    apply(WeakSetPrototypeHas, projectedSites, [site])
  )
    return null;
  // V8 locks its prototype's methods, and they refuse any other receiver: a wrapper a hook hands to
  // the one before it is the hook's own.
  const prototype = ReflectGetPrototypeOf(site);
  const native =
    prototype === null
      ? undefined
      : ReflectGetOwnPropertyDescriptor(prototype, 'getScriptNameOrSourceURL');
  if (native?.configurable !== false) return null;
  try {
    return apply(native.value, site, []);
  } catch {
    return null;
  }
}

function projectCallSite(site: unknown, shifted: ShiftedScripts, modules: ModuleFiles): unknown {
  const url = nativeURL(site);
  if (url === null) return site;
  const callSite = site as CallSiteLike;
  const identity = parseIdentity(url);
  const columnOf = apply(MapPrototypeGet, shifted, [url]) as SourceColumn | undefined;
  const origin = url === undefined ? callSite.getEvalOrigin() : undefined;
  const evaluated = typeof origin === 'string' && apply(StringPrototypeIncludes, origin, [SCHEME]);
  const script = url === undefined ? undefined : fileOf(callSite, modules, url);
  if (!identity && !columnOf && !evaluated && script === undefined) return site;
  if (isExportRead(callSite, script)) return undefined;
  apply(WeakSetPrototypeAdd, projectedSites, [callSite]);
  if (columnOf !== undefined || script !== undefined)
    placeSite(callSite, url as string, columnOf, script);
  let projected = callSite;
  if (evaluated) {
    const place = evaluatedText(origin as string);
    const text = evaluatedText(StringCtor(callSite));
    defineMethods(callSite, { getEvalOrigin: () => place, toString: () => text });
  }
  // An identity without offsets has only a name `sourceURL` could not hold.
  if (identity !== undefined && script === undefined)
    projected = runtimeProxy(callSite, projectionHandler(identity));
  apply(WeakSetPrototypeAdd, projectedSites, [projected]);
  return projected;
}

/**
 * Code a context script gave to `eval`: V8 places it by the script's identity, and names the context's
 * global, a proxy, before it.
 */
function evaluatedText(text: string): string {
  const own = apply(StringPrototypeStartsWith, text, ['Proxy.eval (']) ? 'Proxy.'.length : 0;
  const named = apply(StringPrototypeReplace, apply(StringPrototypeSlice, text, [own]) as string, [
    IDENTITY_IN_ORIGIN_RE,
    (url: string) => parseIdentity(url)?.filename ?? url,
  ]) as string;
  return withoutOwnNames(named);
}

function projectionHandler(identity: ScriptIdentity): ProxyHandler<CallSiteLike> {
  return {
    get(target, key) {
      switch (key) {
        case 'getLineNumber':
          return () => shiftLine(identity.lineOffset, target.getLineNumber());
        case 'getColumnNumber':
          return () =>
            shiftColumn(identity.columnOffset, target.getLineNumber(), target.getColumnNumber());
        case 'getEnclosingLineNumber':
          return () => shiftLine(identity.enclosingLineOffset, target.getEnclosingLineNumber());
        case 'getEnclosingColumnNumber':
          return () =>
            shiftColumn(
              identity.enclosingColumnOffset,
              target.getEnclosingLineNumber(),
              target.getEnclosingColumnNumber(),
            );
        case 'getFunctionName':
          return () => functionName(identity, target);
        case 'getScriptNameOrSourceURL':
          return () => identity.name;
        case 'getFileName':
          return () => identity.filename;
        case 'getEvalOrigin':
          return () => undefined;
        case 'isEval':
          return () => false;
        case 'getTypeName':
          return () => (isBareFrame(identity, target) ? null : typeName(identity, target));
        case 'isToplevel':
          return () => isBareFrame(identity, target) || target.isToplevel();
        case 'toString':
          return () => projectedToString(identity, target);
      }
      return targetMember(target, key);
    },
  };
}

/** Node's name: V8 calls a nameless function of `eval`'d code, as rifty runs a script, `eval`. */
function functionName(identity: ScriptIdentity, target: CallSiteLike): string | null {
  const name = target.getFunctionName();
  if (name === null || isNameless(target, name)) return null;
  return identity.context ? withoutOwnNames(name) : name;
}

/** `$rvmf_`: a script's top-level function; `$rvm.T.`: a function put on `this` (`context-source.ts`). */
const OWN_NAMES_RE = /\$rvm(?:f_|\.T\.)/g;

/** `type`: of the object V8 would name for `this`. */
const withoutOwnNames = (text: string, type = ''): string =>
  apply(StringPrototypeReplace, text, [
    OWN_NAMES_RE,
    (own: string) => (own === '$rvm.T.' ? type : ''),
  ]) as string;

/** The type of the frame's receiver as its author named it. */
function typeName(identity: ScriptIdentity, target: CallSiteLike): string | null {
  const name = target.getTypeName();
  return identity.context && name !== null ? withoutOwnNames(name) : name;
}

/** A script's own top level, or a nameless function called on nothing: a bare location in Node. */
function isBareFrame(identity: ScriptIdentity, target: CallSiteLike): boolean {
  if (functionName(identity, target) !== null || target.isConstructor()) return false;
  // The global of a context is a proxy.
  return target.isToplevel() || (identity.context && target.getTypeName() === 'Proxy');
}

// Node: line + lineOffset; column + columnOffset on physical line 1 only;
// getters return null for a shifted value <= 0.
function shiftLine(lineOffset: number, line: number | null): number | null {
  if (typeof line !== 'number') return line;
  const shifted = line + lineOffset;
  return shifted > 0 ? shifted : null;
}

function shiftColumn(
  columnOffset: number,
  line: number | null,
  column: number | null,
): number | null {
  if (typeof column !== 'number') return column;
  const shifted = column + (line === 1 ? columnOffset : 0);
  return shifted > 0 ? shifted : null;
}

/** Native serialization with the identity location rewritten; zero omitted, negatives printed. */
function projectedToString(identity: ScriptIdentity, target: CallSiteLike): string {
  const text = StringCtor(target.toString());
  const line = target.getLineNumber();
  const column = target.getColumnNumber();
  const raw = `${identity.url}:${line}:${column}`;
  const at = apply(StringPrototypeLastIndexOf, text, [raw]) as number;
  // Unknown shape: keep the visible identity rather than guess a position.
  if (typeof line !== 'number' || typeof column !== 'number' || at < 0) return text;
  const shiftedLine = line + identity.lineOffset;
  const shiftedColumn = column + (line === 1 ? identity.columnOffset : 0);
  let location = identity.name || '<anonymous>';
  if (shiftedLine !== 0) {
    location += `:${shiftedLine}`;
    if (shiftedColumn !== 0) location += `:${shiftedColumn}`;
  }
  if (isBareFrame(identity, target))
    return apply(StringPrototypeStartsWith, text, ['async ']) ? `async ${location}` : location;
  let head = apply(StringPrototypeSlice, text, [0, at]) as string;
  if (identity.context) {
    const type = target.isConstructor() ? null : typeName(identity, target);
    head = withoutOwnNames(head, type === null ? '' : `${type}.`);
  }
  if (functionName(identity, target) === null) {
    const match = apply(RegExpPrototypeExec, EVAL_HEAD_RE, [head]) as RegExpExecArray | null;
    if (match) head = `${match[1]}${match[2] ?? '<anonymous>'} (`;
  }
  return `${head}${location}${apply(StringPrototypeSlice, text, [at + raw.length])}`;
}

export function parseIdentity(url: unknown): ScriptIdentity | undefined {
  if (typeof url !== 'string' || !apply(StringPrototypeStartsWith, url, [SCHEME])) return undefined;
  const match = apply(RegExpPrototypeExec, IDENTITY_RE, [url]) as RegExpExecArray | null;
  if (!match) return undefined;
  const lineOffset = NumberCtor(match[1]);
  const columnOffset = NumberCtor(match[2]);
  const filename = decodeFilename(match[3] ?? '');
  const own = match[4] === undefined ? undefined : decodeFilename(match[4]);
  return {
    url,
    filename,
    name: own ?? filename,
    lineOffset: own === undefined ? lineOffset : 0,
    columnOffset: own === undefined ? columnOffset : 0,
    enclosingLineOffset: lineOffset,
    enclosingColumnOffset: columnOffset,
    context: match[5] !== undefined,
  };
}

/** The `sourceURL` of a script named `file`: whitespace ends one; a quote is not proven for every V8 of the browser floor. */
export const sourceURLOf = (file: string): string =>
  /[\s'"]/.test(file) ? `${SCHEME}0/0/${encodeFilename(file)}` : file;

/** Another script of the name `url` has: `~` and a number, which {@link parseIdentity} drops. */
export const sameNameURL = (url: string, id: number): string =>
  `${apply(StringPrototypeStartsWith, url, [SCHEME]) ? url : `${SCHEME}0/0/${encodeFilename(url)}`}~${id}`;

/** `encodeFilename` leaves no `~` of a name. */
export const isSameNameURL = (url: string): boolean =>
  apply(StringPrototypeStartsWith, url, [SCHEME]) === true &&
  apply(StringPrototypeIncludes, url, ['~']) === true;

// `sourceURL` values end at whitespace: keep [A-Za-z0-9._-],
// escape every other UTF-16 unit (lone surrogates included). No raw `/`, so an
// owner bypass never renders a plausible `/path:line:col`.
export function encodeFilename(filename: string): string {
  // A loop over captured methods: a guest's `RegExp.prototype[Symbol.replace]` must not mint it.
  let out = '';
  for (let i = 0; i < filename.length; i++) {
    const code = apply(StringPrototypeCharCodeAt, filename, [i]) as number;
    if (
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x2e ||
      code === 0x5f ||
      code === 0x2d
    ) {
      out += filename[i];
      continue;
    }
    const hex = apply(StringPrototypeToUpperCase, apply(NumberPrototypeToString, code, [16]), []);
    out +=
      code < 0x100
        ? `%${apply(StringPrototypePadStart, hex, [2, '0'])}`
        : `%u${apply(StringPrototypePadStart, hex, [4, '0'])}`;
  }
  return out;
}

function decodeFilename(encoded: string): string {
  // A loop, not a regex `replace`: `RegExp.prototype[Symbol.replace]` reads a guest's `exec`.
  let out = '';
  for (let i = 0; i < encoded.length; i++) {
    const char = encoded[i] as string;
    const wide = char === '%' && encoded[i + 1] === 'u';
    const digits = wide ? 4 : 2;
    const hex = apply(StringPrototypeSlice, encoded, [
      i + (wide ? 2 : 1),
      i + (wide ? 2 : 1) + digits,
    ]) as string;
    if (
      char === '%' &&
      hex.length === digits &&
      apply(RegExpPrototypeExec, HEX_RE, [hex]) !== null
    ) {
      out += StringFromCharCode(NumberParseInt(hex, 16));
      i += (wide ? 1 : 0) + digits;
    } else out += char;
  }
  return out;
}
