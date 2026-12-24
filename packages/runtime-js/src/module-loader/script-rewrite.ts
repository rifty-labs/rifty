import { asyncContext } from '@riftydev/io/internal';
import type { Options } from 'acorn';
import {
  asyncToken,
  collectAsyncContextWraps,
  installMark,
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

/** Script text compiled outside the module loader (`eval`, `node:vm`), what its own `eval`s run too. */
export function rewriteScript(source: string): { source: string; shifts: readonly number[] } {
  const unchanged = { source, shifts: [] };
  if (!asyncToken.test(source)) return unchanged;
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
  const evals = collectRoutingEdits(parsed.program, { evalIn: source, sloppy: true });
  if (wraps.length === 0 && evals.length === 0) return unchanged;
  const { body, columnShifts } = applyEdits(source, [wraps, evals]);
  installMark(source, wraps);
  installMark(source, evals);
  return { source: body, shifts: columnShifts };
}
