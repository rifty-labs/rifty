/**
 * Cross-Worker prepared module cache (pre-resolved specifiers, pre-transformed
 * sources, and V8 pre-compiled CJS/ESM factories).
 *
 * Every entry is strictly pure compilation metadata — NEVER executed guest code
 * or guest module exports. Immutable npm-image files are keyed by path; mutable
 * VFS files (such as `pnpm.mjs` or `worker.js`) are validated against the owner's
 * authoritative file version token before any hit is accepted.
 */

import { cjsLineOnePrefix, compileValidatedCjsOuter, setCjsLineOnePrefix } from './cjs-factory.ts';
import { compileDirectEsmFactory, compileEsmFactory } from './esm-factory.ts';
import type { EsmDirectFactory, EsmFactory, PreparedEsmTransform } from './esm-job-types.ts';
import type { ModuleKind } from './resolved-module-read.ts';

type CjsOuterFactory = (...helperValues: unknown[]) => (...args: unknown[]) => unknown;

export interface PreparedCjsWireEntry {
  readonly id: string;
  readonly immutable: boolean;
  readonly helpers: readonly string[];
  readonly rewrittenSource?: string;
  readonly rewrittenSourceSab?: SharedArrayBuffer;
  readonly byteOffset?: number;
  readonly byteLength?: number;
  readonly lineOnePrefix: number | undefined;
}

export interface PreparedEsmWireEntry {
  readonly id: string;
  readonly packageRoot: string | null;
  readonly token: string;
  readonly prepared: PreparedEsmTransform;
  readonly bodySab?: SharedArrayBuffer;
  readonly lineMapSab?: SharedArrayBuffer;
}

export interface PreparedResolveWireEntry {
  readonly key: string;
  readonly path: string;
}

export interface PreparedMetaWireEntry {
  readonly id: string;
  readonly kind: ModuleKind;
  readonly packageRoot: string | null;
}

export interface PreparedCacheBatch {
  readonly cjs?: readonly PreparedCjsWireEntry[];
  readonly esm?: readonly PreparedEsmWireEntry[];
  readonly resolves?: readonly PreparedResolveWireEntry[];
  readonly metas?: readonly PreparedMetaWireEntry[];
}

export interface CompiledEsmHit {
  readonly id: string;
  readonly packageRoot: string | null;
  readonly prepared: PreparedEsmTransform;
  readonly factory?: EsmFactory;
  readonly directFactory?: EsmDirectFactory;
}

interface CompiledCjsEntry {
  readonly id: string;
  readonly immutable: boolean;
  readonly outer: CjsOuterFactory;
  readonly lineOnePrefix: number | undefined;
}

interface CompiledEsmEntry {
  readonly id: string;
  readonly packageRoot: string | null;
  readonly token: string;
  readonly prepared: PreparedEsmTransform;
  readonly factory?: EsmFactory;
  readonly directFactory?: EsmDirectFactory;
}

export interface StartTraceStats {
  resolveMs: number;
  resolveHits: number;
  resolveMisses: number;
  readMs: number;
  readHits: number;
  readMisses: number;
  cjsTransformMs: number;
  cjsCompileMs: number;
  cjsHits: number;
  cjsMisses: number;
  cjsEvalMs: number;
  esmTransformMs: number;
  esmCompileMs: number;
  esmHits: number;
  esmMisses: number;
  esmEvalMs: number;
}

const IMMUTABLE_NPM_PREFIX = '/usr/local/lib/node_modules/npm/';

export function isImmutablePreparedPath(path: string): boolean {
  return path.startsWith(IMMUTABLE_NPM_PREFIX);
}

const compiledCjs = new Map<string, CompiledCjsEntry>();
const pendingCompileCjs = new Map<string, PreparedCjsWireEntry>();
const compiledEsm = new Map<string, CompiledEsmEntry>();
const pendingCompileEsm = new Map<string, PreparedEsmWireEntry>();
const preparedResolutions = new Map<string, string>();
const preparedMetas = new Map<
  string,
  { readonly kind: ModuleKind; readonly packageRoot: string | null }
>();

const HOST_SET_TIMEOUT = /* @__PURE__ */ globalThis.setTimeout.bind(globalThis);
const HOST_CLEAR_TIMEOUT = /* @__PURE__ */ globalThis.clearTimeout.bind(globalThis);
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();
let idleCompileTimer: ReturnType<typeof setTimeout> | null = null;
let idleCompileCancelled = false;

function stringToSab(text: string): SharedArrayBuffer | null {
  if (typeof SharedArrayBuffer === 'undefined') return null;
  const bytes = UTF8_ENCODER.encode(text);
  const sab = new SharedArrayBuffer(bytes.byteLength);
  new Uint8Array(sab).set(bytes);
  return sab;
}

function decodeSabSlice(sab: SharedArrayBuffer, byteOffset: number, byteLength: number): string {
  // TextDecoder.decode rejects SharedArrayBuffer views directly; copy once into a private view.
  const copy = new Uint8Array(byteLength);
  copy.set(new Uint8Array(sab, byteOffset, byteLength));
  return UTF8_DECODER.decode(copy);
}

function compileOneCjs(entry: PreparedCjsWireEntry): CompiledCjsEntry | null {
  try {
    const rewrittenSource =
      entry.rewrittenSourceSab !== undefined &&
      entry.byteOffset !== undefined &&
      entry.byteLength !== undefined
        ? decodeSabSlice(entry.rewrittenSourceSab, entry.byteOffset, entry.byteLength)
        : (entry.rewrittenSource ?? '');
    const outer = compileValidatedCjsOuter(entry.helpers, rewrittenSource, entry.id);
    const compiled: CompiledCjsEntry = {
      id: entry.id,
      immutable: entry.immutable,
      outer,
      lineOnePrefix: entry.lineOnePrefix,
    };
    compiledCjs.set(entry.id, compiled);
    return compiled;
  } catch {
    return null;
  }
}

function compileOneEsm(entry: PreparedEsmWireEntry): CompiledEsmEntry | null {
  try {
    const rawTransformed = entry.prepared.transformed;
    const body =
      entry.bodySab !== undefined
        ? decodeSabSlice(entry.bodySab, 0, entry.bodySab.byteLength)
        : rawTransformed.body;
    const lineMap =
      entry.lineMapSab !== undefined ? new Int32Array(entry.lineMapSab) : rawTransformed.lineMap;
    const transformed =
      entry.bodySab !== undefined || entry.lineMapSab !== undefined
        ? { ...rawTransformed, body, lineMap }
        : rawTransformed;
    const prepared: PreparedEsmTransform =
      transformed === rawTransformed ? entry.prepared : { ...entry.prepared, transformed };
    const { globalKeyCheck, functionHelper } = prepared;
    const stub = {
      id: entry.id,
      kind: 'esm' as const,
      source: '',
      packageRoot: entry.packageRoot,
    };
    let compiled: CompiledEsmEntry;
    if (transformed.hasTopLevelAwait && !transformed.needsGeneratorInstantiation) {
      compiled = {
        id: entry.id,
        packageRoot: entry.packageRoot,
        token: entry.token,
        prepared,
        directFactory: compileDirectEsmFactory(
          stub,
          transformed,
          globalKeyCheck,
          functionHelper,
          [],
        ),
      };
    } else {
      compiled = {
        id: entry.id,
        packageRoot: entry.packageRoot,
        token: entry.token,
        prepared,
        factory: compileEsmFactory(
          stub,
          transformed,
          transformed.hasTopLevelAwait,
          globalKeyCheck,
          functionHelper,
          [],
        ),
      };
    }
    compiledEsm.set(entry.id, compiled);
    return compiled;
  } catch {
    return null;
  }
}

function scheduleIdleCompilation(): void {
  if (idleCompileCancelled || idleCompileTimer !== null) return;
  if (pendingCompileCjs.size === 0 && pendingCompileEsm.size === 0) return;
  idleCompileTimer = HOST_SET_TIMEOUT(() => {
    idleCompileTimer = null;
    if (idleCompileCancelled) return;
    // Compile ESM entries first (1 huge bundle like pnpm.mjs) then CJS in 40-file chunks
    // so `init` can preempt cleanly between ticks without ever stalling `node -e ""`.
    if (pendingCompileEsm.size > 0) {
      const first = pendingCompileEsm.entries().next().value as
        | [string, PreparedEsmWireEntry]
        | undefined;
      if (first) {
        pendingCompileEsm.delete(first[0]);
        compileOneEsm(first[1]);
      }
    } else {
      let budget = 40;
      for (const [id, entry] of pendingCompileCjs) {
        pendingCompileCjs.delete(id);
        if (!compiledCjs.has(id)) compileOneCjs(entry);
        if (--budget <= 0) break;
      }
    }
    if (!idleCompileCancelled && (pendingCompileCjs.size > 0 || pendingCompileEsm.size > 0)) {
      scheduleIdleCompilation();
    }
  }, 0);
}

/** Stop deferred idle compilation as soon as `init` arrives for a real command. */
export function stopIdlePreparedCompilation(): void {
  idleCompileCancelled = true;
  if (idleCompileTimer !== null) {
    HOST_CLEAR_TIMEOUT(idleCompileTimer);
    idleCompileTimer = null;
  }
}

// Deduplicate reports sent from this Worker back to Owner.
const reportedCjsIds = new Set<string>();
const reportedEsmIds = new Set<string>();
const reportedResolveKeys = new Set<string>();
const reportedMetaIds = new Set<string>();

let pendingCjs: PreparedCjsWireEntry[] = [];
let pendingEsm: PreparedEsmWireEntry[] = [];
let pendingResolves: PreparedResolveWireEntry[] = [];
let pendingMetas: PreparedMetaWireEntry[] = [];
let flushScheduled = false;

type BatchReporter = (batch: PreparedCacheBatch) => void;
type EsmTokenValidator = (id: string, token: string) => boolean;
type EsmTokenReader = (id: string) => string | null;

let reporter: BatchReporter | null = null;
let esmValidator: EsmTokenValidator | null = null;
let esmTokenReader: EsmTokenReader | null = null;

// Per-invocation cache of validated ESM paths (cleared at start of run).
const validatedThisRun = new Map<string, boolean>();

let traceEnabled = false;
const stats: StartTraceStats = {
  resolveMs: 0,
  resolveHits: 0,
  resolveMisses: 0,
  readMs: 0,
  readHits: 0,
  readMisses: 0,
  cjsTransformMs: 0,
  cjsCompileMs: 0,
  cjsHits: 0,
  cjsMisses: 0,
  cjsEvalMs: 0,
  esmTransformMs: 0,
  esmCompileMs: 0,
  esmHits: 0,
  esmMisses: 0,
  esmEvalMs: 0,
};

export function setStartTraceEnabled(enabled: boolean): void {
  traceEnabled = enabled;
  if (enabled) {
    stats.resolveMs = 0;
    stats.resolveHits = 0;
    stats.resolveMisses = 0;
    stats.readMs = 0;
    stats.readHits = 0;
    stats.readMisses = 0;
    stats.cjsTransformMs = 0;
    stats.cjsCompileMs = 0;
    stats.cjsHits = 0;
    stats.cjsMisses = 0;
    stats.cjsEvalMs = 0;
    stats.esmTransformMs = 0;
    stats.esmCompileMs = 0;
    stats.esmHits = 0;
    stats.esmMisses = 0;
    stats.esmEvalMs = 0;
  }
}

export function isStartTraceEnabled(): boolean {
  return traceEnabled;
}

export function startTraceStats(): StartTraceStats {
  return stats;
}

export function configurePreparedModuleCache(hooks: {
  readonly report?: BatchReporter | null;
  readonly validateEsmToken?: EsmTokenValidator | null;
  readonly readEsmToken?: EsmTokenReader | null;
}): void {
  if ('report' in hooks) reporter = hooks.report ?? null;
  if ('validateEsmToken' in hooks) esmValidator = hooks.validateEsmToken ?? null;
  if ('readEsmToken' in hooks) esmTokenReader = hooks.readEsmToken ?? null;
  validatedThisRun.clear();
}

export function flushPreparedModuleReports(): void {
  flushScheduled = false;
  if (reporter === null) return;
  if (
    pendingCjs.length === 0 &&
    pendingEsm.length === 0 &&
    pendingResolves.length === 0 &&
    pendingMetas.length === 0
  ) {
    return;
  }
  let packedCjs: readonly PreparedCjsWireEntry[] | undefined;
  if (pendingCjs.length > 0) {
    if (typeof SharedArrayBuffer !== 'undefined') {
      const encoded = pendingCjs.map((e) => UTF8_ENCODER.encode(e.rewrittenSource ?? ''));
      let totalBytes = 0;
      for (const b of encoded) totalBytes += b.byteLength;
      const sab = new SharedArrayBuffer(totalBytes);
      const dst = new Uint8Array(sab);
      let offset = 0;
      packedCjs = pendingCjs.map((e, i) => {
        const b = encoded[i]!;
        dst.set(b, offset);
        const out: PreparedCjsWireEntry = {
          id: e.id,
          immutable: e.immutable,
          helpers: e.helpers,
          rewrittenSourceSab: sab,
          byteOffset: offset,
          byteLength: b.byteLength,
          lineOnePrefix: e.lineOnePrefix,
        };
        offset += b.byteLength;
        return out;
      });
    } else {
      packedCjs = pendingCjs;
    }
  }
  const batch: PreparedCacheBatch = {
    ...(packedCjs ? { cjs: packedCjs } : {}),
    ...(pendingEsm.length > 0 ? { esm: pendingEsm } : {}),
    ...(pendingResolves.length > 0 ? { resolves: pendingResolves } : {}),
    ...(pendingMetas.length > 0 ? { metas: pendingMetas } : {}),
  };
  pendingCjs = [];
  pendingEsm = [];
  pendingResolves = [];
  pendingMetas = [];
  try {
    reporter(batch);
  } catch {
    /* reporting is best-effort */
  }
}

function scheduleFlush(): void {
  if (flushScheduled || reporter === null) return;
  flushScheduled = true;
  queueMicrotask(flushPreparedModuleReports);
}

/**
 * Install pre-transformed entries into this realm and schedule deferred idle
 * V8 compilation so `init` for fast commands (like `node -e ""`) is never
 * blocked behind compiling 600 npm CJS files or 11 MB `pnpm.mjs`.
 */
export function installPreparedModuleBatch(batch: PreparedCacheBatch): void {
  if (batch.resolves) {
    for (const r of batch.resolves) {
      preparedResolutions.set(r.key, r.path);
      reportedResolveKeys.add(r.key);
    }
  }
  if (batch.metas) {
    for (const m of batch.metas) {
      preparedMetas.set(m.id, { kind: m.kind, packageRoot: m.packageRoot });
      reportedMetaIds.add(m.id);
    }
  }
  if (batch.cjs) {
    for (const entry of batch.cjs) {
      reportedCjsIds.add(entry.id);
      if (compiledCjs.has(entry.id) || pendingCompileCjs.has(entry.id)) continue;
      pendingCompileCjs.set(entry.id, entry);
    }
  }
  if (batch.esm) {
    for (const entry of batch.esm) {
      reportedEsmIds.add(`${entry.id}\0${entry.token}`);
      const existing = compiledEsm.get(entry.id);
      if (existing && existing.token === entry.token) continue;
      compiledEsm.delete(entry.id);
      pendingCompileEsm.set(entry.id, entry);
    }
  }
  scheduleIdleCompilation();
}

export function lookupPreparedResolution(key: string): string | undefined {
  return preparedResolutions.get(key);
}

export function reportPreparedResolution(key: string, path: string): void {
  if (!isImmutablePreparedPath(path)) return;
  preparedResolutions.set(key, path);
  if (reporter === null || reportedResolveKeys.has(key)) return;
  reportedResolveKeys.add(key);
  pendingResolves.push({ key, path });
  scheduleFlush();
}

export function lookupPreparedModuleMeta(
  id: string,
): { readonly kind: ModuleKind; readonly packageRoot: string | null } | undefined {
  return preparedMetas.get(id);
}

export function reportPreparedModuleMeta(
  id: string,
  kind: ModuleKind,
  packageRoot: string | null,
): void {
  if (!isImmutablePreparedPath(id)) return;
  preparedMetas.set(id, { kind, packageRoot });
  if (reporter === null || reportedMetaIds.has(id)) return;
  reportedMetaIds.add(id);
  pendingMetas.push({ id, kind, packageRoot });
  scheduleFlush();
}

export function hasImmutablePreparedCjs(id: string): boolean {
  const entry = compiledCjs.get(id);
  if (entry?.immutable) return true;
  const pending = pendingCompileCjs.get(id);
  return pending?.immutable === true;
}

export function lookupPreparedCjsOuter(
  id: string,
  hasChildGlobal: boolean,
): CjsOuterFactory | null {
  if (hasChildGlobal) return null;
  let entry = compiledCjs.get(id);
  if (!entry) {
    const pending = pendingCompileCjs.get(id);
    if (pending?.immutable) {
      pendingCompileCjs.delete(id);
      entry = compileOneCjs(pending) ?? undefined;
    }
  }
  if (!entry || !entry.immutable) return null;
  if (entry.lineOnePrefix !== undefined) setCjsLineOnePrefix(id, entry.lineOnePrefix);
  return entry.outer;
}

export function reportPreparedCjs(entry: PreparedCjsWireEntry): void {
  if (!entry.immutable) return;
  if (reporter === null || reportedCjsIds.has(entry.id)) return;
  reportedCjsIds.add(entry.id);
  pendingCjs.push(entry);
  scheduleFlush();
}

export function resolveOrCompileCjsFactory<TFactory>(
  filename: string,
  hasChildGlobal: boolean,
  instantiate: (outer: CjsOuterFactory) => TFactory,
  transformMiss: () => { readonly helpers: readonly string[]; readonly source: string },
  compileMiss: (helpers: readonly string[], source: string) => CjsOuterFactory,
): TFactory {
  const tracing = traceEnabled;
  const cachedOuter = lookupPreparedCjsOuter(filename, hasChildGlobal);
  if (cachedOuter !== null) {
    if (tracing) stats.cjsHits++;
    const t0 = tracing ? performance.now() : 0;
    const fn = instantiate(cachedOuter);
    if (tracing) stats.cjsCompileMs += performance.now() - t0;
    return fn;
  }
  if (tracing) stats.cjsMisses++;
  const tTransform = tracing ? performance.now() : 0;
  const { helpers, source } = transformMiss();
  if (tracing) stats.cjsTransformMs += performance.now() - tTransform;
  const tCompile = tracing ? performance.now() : 0;
  const fn = instantiate(compileMiss(helpers, source));
  if (tracing) stats.cjsCompileMs += performance.now() - tCompile;
  if (!hasChildGlobal && isImmutablePreparedPath(filename)) {
    reportPreparedCjs({
      id: filename,
      immutable: true,
      helpers,
      rewrittenSource: source,
      lineOnePrefix: cjsLineOnePrefix(filename),
    });
  }
  return fn;
}

export function traceCjsEval<T>(run: () => T): T {
  if (!traceEnabled) return run();
  const t0 = performance.now();
  try {
    return run();
  } finally {
    stats.cjsEvalMs += performance.now() - t0;
  }
}

export function lookupValidatedPreparedEsm(id: string): CompiledEsmHit | null {
  let entry = compiledEsm.get(id);
  const pending = entry ? undefined : pendingCompileEsm.get(id);
  const token = entry?.token ?? pending?.token;
  if (token === undefined) return null;
  let valid = validatedThisRun.get(id);
  if (valid === undefined) {
    if (isImmutablePreparedPath(id)) {
      valid = true;
    } else if (esmValidator !== null) {
      valid = esmValidator(id, token);
    } else {
      valid = false;
    }
    validatedThisRun.set(id, valid);
  }
  if (!valid) {
    compiledEsm.delete(id);
    pendingCompileEsm.delete(id);
    return null;
  }
  if (!entry && pending) {
    pendingCompileEsm.delete(id);
    entry = compileOneEsm(pending) ?? undefined;
  }
  if (!entry) return null;
  return {
    id: entry.id,
    packageRoot: entry.packageRoot,
    prepared: entry.prepared,
    factory: entry.factory,
    directFactory: entry.directFactory,
  };
}

export function reportPreparedEsm(
  id: string,
  packageRoot: string | null,
  sourceLength: number,
  prepared: PreparedEsmTransform,
): void {
  // Only share sizeable ESM bundles (e.g., pnpm.mjs 11MB, worker.js 450KB) or immutable npm ESM.
  if (sourceLength < 4096 && !isImmutablePreparedPath(id)) return;
  if (reporter === null) return;
  const token = isImmutablePreparedPath(id) ? 'immutable' : (esmTokenReader?.(id) ?? null);
  if (token === null) return;
  const key = `${id}\0${token}`;
  if (reportedEsmIds.has(key)) return;
  reportedEsmIds.add(key);
  const bodySab = stringToSab(prepared.transformed.body);
  let lineMapSab: SharedArrayBuffer | undefined;
  if (typeof SharedArrayBuffer !== 'undefined') {
    const lm = prepared.transformed.lineMap;
    lineMapSab = new SharedArrayBuffer(lm.length * 4);
    new Int32Array(lineMapSab).set(lm);
  }
  const packedLineMap =
    lineMapSab !== undefined
      ? new Int32Array(0)
      : prepared.transformed.lineMap instanceof Int32Array
        ? prepared.transformed.lineMap
        : Int32Array.from(prepared.transformed.lineMap);
  pendingEsm.push({
    id,
    packageRoot,
    token,
    ...(bodySab !== null ? { bodySab } : {}),
    ...(lineMapSab !== undefined ? { lineMapSab } : {}),
    prepared: {
      ...prepared,
      transformed: {
        ...prepared.transformed,
        ...(bodySab !== null ? { body: '' } : {}),
        lineMap: packedLineMap,
      },
    },
  });
  // Large ESM transforms (like pnpm.mjs) are now zero-copy SharedArrayBuffers, so
  // posting to owner and broadcasting to idle pool Workers takes < 0.2 ms on owner.
  flushPreparedModuleReports();
}
