/**
 * The loader's analyses of a read-only image's files, computed at the image's build
 * (`analysis-table-text.ts`) and shipped in it as one JSON line: `{ path: [SHA-512 of the bytes
 * (base64), byte length, ModuleAnalysis] }`. A lookup answers only for a path under the image's root
 * whose bytes, just read, have that length and digest (ADR-0684); anything else computes as without
 * one. Nothing at load has an effect: a bundle that never looks up (the page's) keeps none of it.
 */
import { primordials } from '@riftydev/io';
import { Sha512 } from '../builtins/crypto-sha512.ts';
import type { ModuleAnalysis, ModuleAnalysisLookup } from './resolved-module-read.ts';

// Captured at load: a guest's later `JSON.parse`, `Object.*` or decoder is none of these.
const jsonParse = JSON.parse;
const freeze = Object.freeze;
const keys = Object.keys;
const setPrototypeOf = Object.setPrototypeOf;
const isArray = Array.isArray;
const utf8 = /* @__PURE__ */ new TextDecoder();
const decode = /* @__PURE__ */ utf8.decode.bind(utf8);
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

type Row = readonly [digest: string, length: number, analysis: ModuleAnalysis];

export function sha512Base64(bytes: Uint8Array): string {
  const hash = new Sha512(64);
  hash.update(bytes);
  const d = hash.digest();
  let out = '';
  // 64 bytes: 21 full groups, then one byte (`==`).
  for (let i = 0; i < 63; i += 3) {
    const n = ((d[i] as number) << 16) | ((d[i + 1] as number) << 8) | (d[i + 2] as number);
    out += B64[n >> 18]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  const last = d[63] as number;
  return `${out}${B64[last >> 2]!}${B64[(last & 3) << 4]!}==`;
}

/** Own properties only: every object of the parsed line loses its prototype, then freezes. */
function owned<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  if (!isArray(value)) setPrototypeOf(value, null);
  const names = keys(value);
  for (let i = 0; i < names.length; i++) owned((value as Record<string, unknown>)[names[i]!]);
  return freeze(value);
}

/** The parsed line `load` returns; `undefined`: none yet; `null`: none to be had (a throw, no table). */
function readTable(load: () => Uint8Array | undefined): Record<string, Row> | null | undefined {
  try {
    const line = load();
    if (line === undefined) return undefined;
    const parsed = owned(jsonParse(decode(line)) as unknown);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, Row>) : null;
  } catch {
    return null;
  }
}

/**
 * `root`'s records, from the line `load` returns on the first lookup of a path under `root`
 * (`undefined`: none yet, asked again next time). A throw, or a line that does not parse, turns the
 * lookup off for its realm.
 */
export function analysisTableLookup(
  root: string,
  load: () => Uint8Array | undefined,
): ModuleAnalysisLookup {
  const prefix = `${root}/`;
  // `primordials` is frozen at io's load: read here, it is the same function.
  const startsWith = primordials.StringPrototypeStartsWith;
  let table: Record<string, Row> | null | undefined;
  return (bytes, path) => {
    if (!startsWith(path, prefix)) return undefined;
    if (table === undefined) table = readTable(load);
    const row = table?.[path];
    if (!isArray(row) || row[1] !== bytes.length || row[0] !== sha512Base64(bytes))
      return undefined;
    return row[2];
  };
}
