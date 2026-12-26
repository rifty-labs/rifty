import { asyncContext } from '@riftydev/io/internal';
import type { Options } from 'acorn';
import {
  asyncToken,
  collectAsyncContextWraps,
  installMark,
  markOf,
  parseNotingAsync,
} from './async-context-rewrite.ts';
import { applyEdits } from './esm-edits.ts';
import { collectRoutingEdits } from './function-construct-sites.ts';

asyncContext.e = class {
  ª: unknown;
  constructor(text: unknown) {
    this.ª = typeof text === 'string' ? rewriteScript(text).source : text;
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
): RewrittenScript {
  const unchanged = { source, shifts: [] };
  const imports = dynamicImport && /\bimport\b/.test(source);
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
  } catch (error) {
    if (imports) throw error;
    return unchanged; // the engine reports it
  }
  const { wraps } = collectAsyncContextWraps(parsed.suspending, source);
  const evals = inContext
    ? []
    : collectRoutingEdits(parsed.program, { evalIn: source, sloppy: true, dynamicImport });
  if (wraps.length === 0 && evals.length === 0) return unchanged;
  const { body, columnShifts } = applyEdits(source, [wraps, evals]);
  if (!inContext) {
    installMark(source, wraps);
    installMark(source, evals);
  }
  return { source: body, shifts: columnShifts, mark: markOf(source) };
}
