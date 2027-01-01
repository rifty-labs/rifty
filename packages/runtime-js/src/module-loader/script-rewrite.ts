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
const exec = primordials.RegExpPrototypeExec as (pattern: RegExp, text: string) => unknown;
/** A call, with comments before the parenthesis too. */
const importCall = /\bimport(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/.*[\n\r\u2028\u2029])*\(/;
const { getOwnPropertyDescriptor, hasOwn } = Object;
const realm = globalThis;
// biome-ignore lint/security/noGlobalEval: the one value whose call by its name is a direct `eval`.
const realmEval = eval;

asyncContext.e = class {
  ª: unknown;
  /** `dynamicImport`: the `import()` helper a direct `eval` sees. */
  constructor(text: unknown, dynamicImport?: string) {
    this.ª = typeof text === 'string' ? rewriteEvalText(text, dynamicImport) : text;
  }
};

/** Not a guest's: read without running a getter. */
function evalIsRealm(): boolean {
  const own = getOwnPropertyDescriptor(realm, 'eval');
  return own !== undefined && hasOwn(own, 'value') && own.value === realmEval;
}

/** Text without `import(…)`, or a replaced `eval`'s, goes as without a helper. */
function rewriteEvalText(text: string, dynamicImport?: string): string {
  if (
    dynamicImport &&
    includes(text, 'import') &&
    exec(importCall, text) !== null &&
    evalIsRealm()
  ) {
    try {
      return rewriteScript(text, false, dynamicImport, undefined, 0, true).source;
    } catch {
      // acorn does not read it: the engine reports it, or runs it.
    }
  }
  return rewriteScript(text).source;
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
  /** `source` is a direct `eval`'s: only its own `import()` calls `dynamicImport`. */
  evalText = false,
): RewrittenScript {
  const counters =
    filename === undefined ? undefined : coverage.edits?.(source, filename, false, head);
  const { body: counted, columnShifts: shifts } = counters
    ? applyEdits(source, counters)
    : { body: source, columnShifts: [] };
  const unchanged = { source: counted, shifts, mark: counters && markOf(source) };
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
    : collectRoutingEdits(parsed.program, {
        evalIn: evalText && !asyncToken.test(source) ? undefined : source,
        sloppy: true,
        dynamicImport,
        evalText,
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
