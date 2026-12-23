/** The target a package's `exports` or `imports` gives a request (Node `PACKAGE_TARGET_RESOLVE`). */
import { activeConditions } from './resolver-profile.ts';

export type ExportsField =
  | string
  | { [key: string]: ExportsField | null }
  | readonly ExportsField[]
  | null;

export function resolveImports(
  field: ExportsField,
  specifier: string,
  esm: boolean,
): string | null {
  if (field === null || typeof field !== 'object' || Array.isArray(field)) return null;
  const obj = field as { [key: string]: ExportsField | null };
  const direct = obj[specifier];
  if (direct !== undefined && direct !== null) {
    return resolveConditionTree(direct, esm);
  }
  const wildcard = findWildcard(obj, specifier);
  // `undefined` = no pattern matched; `null` = most-specific pattern is a block.
  // Both mean no resolution; only a real target resolves.
  if (wildcard !== null && wildcard !== undefined) {
    return resolveConditionTree(wildcard, esm);
  }
  return null;
}

export function resolveExports(field: ExportsField, subpath: string, esm: boolean): string | null {
  if (typeof field === 'string') return subpath === '.' ? field : null;
  if (Array.isArray(field)) {
    const tried = field as readonly ExportsField[];
    for (const item of tried) {
      const r = resolveExports(item, subpath, esm);
      if (r !== null) return r;
    }
    return null;
  }
  if (field === null || typeof field !== 'object') return null;

  const obj = field as { [key: string]: ExportsField | null };
  const keys = Object.keys(obj);
  const hasSubpaths = keys.some((k) => k.startsWith('.'));

  if (hasSubpaths) {
    const direct = obj[subpath];
    if (direct !== undefined && direct !== null) {
      return resolveConditionTree(direct, esm);
    }
    const wildcard = findWildcard(obj, subpath);
    // `undefined` = no pattern matched; `null` = most-specific pattern is a block
    // (e.g. effect's `"./internal/*": null`) → caller throws
    // ERR_PACKAGE_PATH_NOT_EXPORTED. Only a real target resolves.
    if (wildcard !== null && wildcard !== undefined) {
      return resolveConditionTree(wildcard, esm);
    }
    return null;
  }

  if (subpath !== '.') return null;
  return resolveConditionTree(field, esm);
}

function resolveConditionTree(node: ExportsField, esm: boolean): string | null {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) {
    for (const item of node) {
      const r = resolveConditionTree(item, esm);
      if (r !== null) return r;
    }
    return null;
  }
  if (node === null || typeof node !== 'object') return null;
  const conditions = activeConditions(esm);
  const conditional = node as Record<string, ExportsField | null>;
  // Node walks conditional-object keys in declaration order. `conditions` is a
  // membership set, not a priority list: an earlier `default` intentionally
  // shadows a later `module-sync`, and import/require use this same chokepoint.
  for (const cond of Object.keys(conditional)) {
    if (!conditions.includes(cond)) continue;
    const sub = conditional[cond];
    if (sub === null) return null;
    if (sub !== undefined) {
      const r = resolveConditionTree(sub, esm);
      if (r !== null) return r;
    }
  }
  return null;
}

/**
 * Resolve a `*`-pattern key against `subpath`, picking the MOST-SPECIFIC match
 * per Node's `PACKAGE_IMPORTS_EXPORTS_RESOLVE` (not first-by-insertion-order):
 * longest pattern base (before `*`) wins, ties broken on longest trailer (after
 * `*`). effect@4 declares a catch-all `./*` alongside more-specific null blocks
 * (`./internal/*`); a first-match scan would leak `effect/internal/x` through
 * `./*` instead of letting the block deny it.
 *
 * A winning target of `null`/`undefined` is a deliberate BLOCK: return `null`
 * so the caller throws `ERR_PACKAGE_PATH_NOT_EXPORTED`, never falling through to a
 * less-specific non-null pattern.
 *
 * @returns `undefined` = no pattern matched (vs blocked); substituted target
 * when a non-null pattern wins; `null` when the winner is a block.
 */
function findWildcard(
  obj: { [key: string]: ExportsField | null },
  subpath: string,
): ExportsField | null | undefined {
  let bestKey: string | null = null;
  let bestStar = '';
  let bestBaseLen = -1;
  let bestTrailerLen = -1;
  for (const key of Object.keys(obj)) {
    if (!key.includes('*')) continue;
    const [prefix, suffix] = key.split('*');
    if (prefix === undefined || suffix === undefined) continue;
    // Matches when subpath carries prefix+suffix without overlap.
    if (
      subpath.length >= prefix.length + suffix.length &&
      subpath.startsWith(prefix) &&
      subpath.endsWith(suffix)
    ) {
      // Specificity: longer base wins, tie → longer trailer.
      if (
        prefix.length > bestBaseLen ||
        (prefix.length === bestBaseLen && suffix.length > bestTrailerLen)
      ) {
        bestKey = key;
        bestStar = subpath.slice(prefix.length, subpath.length - suffix.length);
        bestBaseLen = prefix.length;
        bestTrailerLen = suffix.length;
      }
    }
  }
  if (bestKey === null) return undefined;
  const tmpl = obj[bestKey];
  if (tmpl === undefined || tmpl === null) return null;
  return substituteStar(tmpl, bestStar);
}

function substituteStar(node: ExportsField, star: string): ExportsField {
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
