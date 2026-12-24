/**
 * Pure resolver for a `node <file>` argument (ADR-0155). Absolutizes the arg
 * against the shell cwd — it does NOT check existence: a missing entry flows on
 * into `runNodeEntry` → the module loader, which emits real Node's
 * `Error: Cannot find module '<abs>' … { code:'MODULE_NOT_FOUND', requireStack: [] }`
 * (backlog/runtime-js/node-entry-miss-node-shape).
 *
 * `@riftydev/vfs` exports no `resolve`; this mirrors the shell's own
 * `resolve(cwd, p)` (commands/_shared.ts) via the public path helpers:
 * `normalizePath(isAbsolute(p) ? p : joinPath(cwd, p))`.
 */
import { isAbsolute, joinPath, normalizePath } from '@riftydev/vfs/internal';

/** Resolve (absolutize) a `node <file>` arg against cwd. No existence check. */
export function resolveNodeEntry(cwd: string, arg: string): string {
  return normalizePath(isAbsolute(arg) ? arg : joinPath(cwd, arg));
}
