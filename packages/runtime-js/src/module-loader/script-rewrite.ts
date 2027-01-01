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
/** May hold `import(…)`, a comment before the parenthesis too, or an `eval` whose text may. */
const evalTextToken = /\bimport\s*[(/]|\beval\b/;
// biome-ignore lint/security/noGlobalEval: the one value whose call by its name is a direct `eval`.
const realmEval = eval;

/** `(text)`; a direct `eval` gives `(eval, helper, text)`: a replaced one's text gets no `import()` helper. */
asyncContext.e = class {
  ª: unknown;
  constructor(...given: [text: unknown] | [callee: unknown, dynamicImport: string, text: unknown]) {
    const text = given.length === 3 ? given[2] : given[0];
    const dynamicImport = given.length === 3 && given[0] === realmEval ? given[1] : undefined;
    this.ª = typeof text === 'string' ? rewriteEvalText(text, dynamicImport) : text;
  }
};

function rewriteEvalText(text: string, dynamicImport: string | undefined): string {
  // `includes` first: every direct `eval` of a module asks.
  const asks =
    dynamicImport !== undefined &&
    (includes(text, 'import') || includes(text, 'eval')) &&
    evalTextToken.test(text);
  if (!asks) return rewriteScript(text).source;
  try {
    return rewriteScript(text, false, dynamicImport, undefined, 0, dynamicImport).source;
  } catch {
    return text; // the engine reports it
  }
}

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
  /** What `import()` in text its direct `eval`s compile calls. */
  evalImport?: string,
): RewrittenScript {
  const counters =
    filename === undefined ? undefined : coverage.edits?.(source, filename, false, head);
  const { body: counted, columnShifts: shifts } = counters
    ? applyEdits(source, counters)
    : { body: source, columnShifts: [] };
  const unchanged = { source: counted, shifts, mark: counters && markOf(source) };
  const imports = dynamicImport && /\bimport\b/.test(source);
  if (!imports && evalImport === undefined && !asyncToken.test(source)) return unchanged;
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
    : collectRoutingEdits(parsed.program, {
        evalIn: source,
        sloppy: true,
        dynamicImport,
        evalImport,
      });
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
