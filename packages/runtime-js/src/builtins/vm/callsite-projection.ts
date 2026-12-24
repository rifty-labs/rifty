/**
 * ADR-0450 CallSite projection: a CallSite whose `sourceURL` is an offset
 * identity (`rifty-vm://<line>/<column>/<file>[/<own name>]`) is handed out as a
 * Proxy with Node's positions; one of a loader-compiled module ({@link ModuleFrames})
 * with its file name. Pure; the realm stack hook owner applies it
 * (`internal/error-stack-hook.ts`), `script-offsets.ts` mints the identities.
 */
import { runtimeProxy } from '../../internal/proxy-identity.ts';

interface CallSiteLike {
  getScriptNameOrSourceURL(): unknown;
  getFunctionName(): string | null;
  getMethodName(): string | null;
  isEval(): boolean;
  getLineNumber(): number | null;
  getColumnNumber(): number | null;
  getEnclosingLineNumber(): number | null;
  getEnclosingColumnNumber(): number | null;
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
}

/** What a guest hook reads of a module compiled from a string. */
export interface ModuleFrames {
  /** Node's `getFileName()`: the path, for an ES module its `file:` URL. */
  readonly file: string;
  /** Line-1 columns the CommonJS wrapper adds; undefined for an ES module (positions: compat). */
  readonly lineOnePrefix?: number;
}

type ModulesByUrl = (url: string) => ModuleFrames | undefined;

export const SCHEME = 'rifty-vm://';
const IDENTITY_RE = /^rifty-vm:\/\/(-?\d+)\/(-?\d+)\/([A-Za-z0-9._%-]*)(?:\/([A-Za-z0-9._%-]+))?$/;

const projectedSites = new WeakSet<object>();
// Captured: a guest's `WeakSet` / `bind` must not reach a hooked `.stack` read.
const apply = Reflect.apply;
const WeakSetPrototypeHas = WeakSet.prototype.has;
const WeakSetPrototypeAdd = WeakSet.prototype.add;
const FunctionPrototypeBind = Function.prototype.bind;
const ReflectGet = Reflect.get;
const ReflectDefineProperty = Reflect.defineProperty;
const ArrayIsArray = Array.isArray;
const StringCtor = String;
const NumberCtor = Number;
const NumberParseInt = Number.parseInt;
const StringFromCharCode = String.fromCharCode;
const StringPrototypeLastIndexOf = String.prototype.lastIndexOf;
const StringPrototypeSlice = String.prototype.slice;
const StringPrototypeStartsWith = String.prototype.startsWith;
const StringPrototypeCharCodeAt = String.prototype.charCodeAt;
const StringPrototypeToUpperCase = String.prototype.toUpperCase;
const StringPrototypePadStart = String.prototype.padStart;
const NumberPrototypeToString = Number.prototype.toString;
const RegExpPrototypeExec = RegExp.prototype.exec;
const HEX_RE = /^[0-9A-F]+$/;
const WHITESPACE = /\s/;
/** `async `, `new `, the type and the method around V8's `eval` for a nameless function. */
const EVAL_HEAD = /^(async )?(new )?(?:(.+)\.)?eval(?: \[as (.+)\])? \($/;
const encodeURIComponentPrimordial = encodeURIComponent;

/** A trace with every offset-identity CallSite, and every one of `modules`, handed out as its projection. */
export function projectTrace(trace: unknown, modules?: ModulesByUrl): unknown {
  if (!ArrayIsArray(trace)) return trace;
  let projected: unknown[] | undefined;
  for (let index = 0; index < trace.length; index++) {
    const site: unknown = trace[index];
    const next = projectCallSite(site, modules);
    if (next === site) continue;
    projected ??= copyTrace(trace);
    projected[index] = next;
  }
  return projected ?? trace;
}

// Own elements defined, not assigned or iterated: no guest iterator or `Array.prototype` setter.
function copyTrace(trace: readonly unknown[]): unknown[] {
  const copy: unknown[] = [];
  for (let index = 0; index < trace.length; index++)
    ReflectDefineProperty(copy, index, {
      __proto__: null,
      value: trace[index],
      writable: true,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
  return copy;
}

function projectCallSite(site: unknown, modules: ModulesByUrl | undefined): unknown {
  if (
    typeof site !== 'object' ||
    site === null ||
    apply(WeakSetPrototypeHas, projectedSites, [site])
  )
    return site;
  const callSite = site as CallSiteLike;
  if (typeof callSite.getScriptNameOrSourceURL !== 'function') return site;
  const url = callSite.getScriptNameOrSourceURL();
  const frames = typeof url === 'string' && callSite.isEval() ? modules?.(url) : undefined;
  const identity = frames ? undefined : parseIdentity(url);
  if (!frames && !identity) return site;
  const proxy = runtimeProxy(
    callSite,
    frames ? moduleHandler(frames) : projectionHandler(identity as ScriptIdentity),
  );
  apply(WeakSetPrototypeAdd, projectedSites, [proxy]);
  return proxy;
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
        case 'getScriptNameOrSourceURL':
          return () => identity.name;
        case 'getEvalOrigin':
          return () => identity.filename;
        case 'toString':
          return () => projectedToString(identity, target);
      }
      return ownMember(target, key);
    },
  };
}

/** CallSite natives check their receiver: bound to the real CallSite. */
function ownMember(target: CallSiteLike, key: PropertyKey): unknown {
  const value: unknown = ReflectGet(target, key, target);
  return typeof value === 'function' && key !== 'constructor'
    ? apply(FunctionPrototypeBind, value, [target])
    : value;
}

function moduleHandler(frames: ModuleFrames): ProxyHandler<CallSiteLike> {
  const { file, lineOnePrefix = 0 } = frames;
  return {
    get(target, key) {
      switch (key) {
        case 'getFileName':
        case 'getScriptNameOrSourceURL':
          return () => file;
        case 'isEval':
          return () => false;
        case 'getEvalOrigin':
          return () => undefined;
        case 'getFunctionName':
          return () => {
            const name = target.getFunctionName();
            return name === 'Object.<anonymous>' || isNameless(target) ? null : name;
          };
        case 'getColumnNumber':
          return () =>
            shiftColumn(-lineOnePrefix, target.getLineNumber(), target.getColumnNumber());
        case 'getEnclosingColumnNumber':
          return () =>
            shiftColumn(
              -lineOnePrefix,
              target.getEnclosingLineNumber(),
              target.getEnclosingColumnNumber(),
            );
        case 'toString':
          return () => moduleToString(file, lineOnePrefix, target);
      }
      return ownMember(target, key);
    },
  };
}

/** V8 names a nameless function of an eval script `eval`; a method so called is itself. */
function isNameless(target: CallSiteLike): boolean {
  return target.getFunctionName() === 'eval' && target.getMethodName() !== 'eval';
}

/** Native serialization at the source's place, without V8's `eval` for a nameless function. */
function moduleToString(file: string, lineOnePrefix: number, target: CallSiteLike): string {
  const text = StringCtor(target.toString());
  const line = target.getLineNumber();
  const column = target.getColumnNumber();
  const raw = `${target.getScriptNameOrSourceURL()}:${line}:${column}`;
  const at = apply(StringPrototypeLastIndexOf, text, [raw]) as number;
  if (at < 0) return text;
  const place = `${file}:${line}:${shiftColumn(-lineOnePrefix, line, column)}`;
  const head = apply(StringPrototypeSlice, text, [0, at]) as string;
  const named = isNameless(target)
    ? (apply(RegExpPrototypeExec, EVAL_HEAD, [head]) as RegExpExecArray | null)
    : null;
  if (!named) return `${head}${place}${apply(StringPrototypeSlice, text, [at + raw.length])}`;
  const type = named[3];
  const nameless = `${named[2] ?? ''}${type === undefined ? '' : `${type}.`}${named[4] ?? '<anonymous>'}`;
  return named[2] === undefined && type === undefined
    ? `${named[1] ?? ''}${place}`
    : `${named[1] ?? ''}${nameless} (${place})`;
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
  return `${apply(StringPrototypeSlice, text, [0, at])}${location}${apply(StringPrototypeSlice, text, [at + raw.length])}`;
}

function parseIdentity(url: unknown): ScriptIdentity | undefined {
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
  };
}

/**
 * The `sourceURL` of code compiled as `name`: V8 drops one with whitespace, so that is escaped
 * (a line break would end the comment too).
 */
export function sourceURLOf(name: string): string {
  if (apply(RegExpPrototypeExec, WHITESPACE, [name]) === null) return name;
  let out = '';
  for (let i = 0; i < name.length; i++) {
    const char = name[i] as string;
    out +=
      apply(RegExpPrototypeExec, WHITESPACE, [char]) === null
        ? char
        : encodeURIComponentPrimordial(char);
  }
  return out;
}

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
