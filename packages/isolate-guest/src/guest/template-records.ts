/**
 * The loader's records of a template (ADR-0572 Corrections 2026-12-21) looked up for the guest's
 * runs, and the lookups counted.
 */
import type { ModuleAnalysisLookup } from '@riftydev/runtime-js/internal';
import { LayeredFsSync } from '@riftydev/vfs/internal';
import type { TemplateIndex } from '../template-layer.ts';

const ownRead = LayeredFsSync.prototype.readFileBytesSync;
const bindFn = Function.prototype.bind;
/**
 * The loader's lookups since load: a record found (`hits`) or none (`misses`). An observation only,
 * read by an embedder's test ({@link records}): the recorded and the live path are equal by design,
 * so a lookup that silently misses shows nowhere else; nothing here decides on it.
 */
const lookups = { hits: 0, misses: 0 };

/**
 * A read hands the loader a copy (`copyOnReadFs`, ADR-0626): its record is the one of `fs`'s own
 * bytes at the read's real path, looked up in the read's step; that view goes to the index alone.
 * Bound before guest code (`restoreLayered`).
 */
export function recordLookup(index: TemplateIndex, fs: LayeredFsSync): ModuleAnalysisLookup {
  const own = Reflect.apply(bindFn, ownRead, [fs]) as (path: string) => Uint8Array;
  return (_copy, path) => {
    const found = index.analysis(own(path));
    if (found === undefined) lookups.misses++;
    else lookups.hits++;
    return found;
  };
}

/** {@link lookups} as they stand. */
export function records(): { hits: number; misses: number } {
  return { hits: lookups.hits, misses: lookups.misses };
}
