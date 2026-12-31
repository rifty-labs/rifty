import { primordials } from '@riftydev/io';
import { asyncContext } from '@riftydev/io/internal';
import type { Options } from 'acorn';
import {
  asyncToken,
  collectAsyncContextWraps,
  installMark,
  markOf,
  parseNotingAsync,
} from './async-context-rewrite.ts';
import { coverage } from './coverage-edits.ts';
import { applyEdits } from './esm-edits.ts';
import { collectRoutingEdits } from './function-construct-sites.ts';

const includes = primordials.StringPrototypeIncludes as (text: string, part: string) => boolean;
const importToken = /\bimport\b/;

asyncContext.e = class {
  ª: unknown;
  /** `dynamicImport`: the helper a direct `eval` sees. */
  constructor(text: unknown, dynamicImport?: string) {
    this.ª = typeof text === 'string' ? rewriteScript(text, false, dynamicImport).source : text;
  }
};

interface RewrittenScript {
  readonly source: string;
  readonly shifts: readonly number[];
  /** The name its insertions read the cell by. */
  readonly mark?: string;
}

/**
 * Script text compiled outside the module loader (`eval`, `node:vm`), what its own `eval`s run too.
 * `inContext`: a `node:vm` context reads neither the realm's globals nor its `eval`; `scope-engine.ts`
 * gives it the cell and rewrites those texts itself. `dynamicImport`: what `import()` calls.
 */
export function rewriteScript(
  source: string,
  inContext = false,
  dynamicImport?: string,
  filename?: string,
  /** `source` is a function: its body starts here, 3 characters before the end its last. */
  head = 0,
): RewrittenScript {
  const counters =
    filename === undefined ? undefined : coverage.edits?.(source, filename, false, head);
  const { body: counted, columnShifts: shifts } = counters
    ? applyEdits(source, counters)
    : { body: source, columnShifts: [] };
  const unchanged = { source: counted, shifts, mark: counters && markOf(source) };
  // `includes` first: every direct `eval` of a module asks.
  const imports = dynamicImport && includes(source, 'import') && importToken.test(source);
  if (!imports && !asyncToken.test(source)) return unchanged;
  let parsed: ReturnType<typeof parseNotingAsync>;
  try {
    parsed = parseNotingAsync(source, {
      ecmaVersion: 'latest',
      allowNewTargetOutsideFunction: true,
      allowReturnOutsideFunction: true, // the body of `vm.compileFunction`
      allowSuperOutsideMethod: true,
      checkPrivateFields: false,
    } as Options);
  } catch {
    return unchanged; // the engine reports it
  }
  const { wraps } = collectAsyncContextWraps(parsed.suspending, source);
  const evals = inContext
    ? []
    : collectRoutingEdits(parsed.program, { evalIn: source, sloppy: true, dynamicImport });
  if (wraps.length === 0 && evals.length === 0) return unchanged;
  const { body, columnShifts } = applyEdits(
    source,
    counters ? [counters[0], wraps, evals, counters[1]] : [wraps, evals],
  );
  if (!inContext) {
    installMark(source, wraps);
    installMark(source, evals);
  }
  return { source: body, shifts: columnShifts, mark: markOf(source) };
}
