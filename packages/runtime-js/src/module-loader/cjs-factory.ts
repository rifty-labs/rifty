import { setColumnShifts, setModuleFile } from '../internal/error-stack-hook.ts';
import { HostFunction } from '../internal/host-function.ts';
import { CHILD_GLOBALS } from './cjs-source-rewrite.ts';
import { embedderScope } from './embedder-scope.ts';

// biome-ignore lint/security/noGlobalEval: validated CJS function bodies need native source coordinates.
const indirectEval = eval;
const objectDefineProperty = Object.defineProperty;
const reflectApply = Reflect.apply;
const mapGet = Map.prototype.get;
const mapSet = Map.prototype.set;
type Factory = (...args: unknown[]) => unknown;
/** Line-1 prefix length of the last shared-line factory compiled per filename. */
const lineOnePrefix = new Map<string, number>();

/**
 * How far line 1 columns of `filename`'s CJS factory frames sit right of the
 * source (the fatal report projects them back); undefined when not compiled.
 */
export function cjsLineOnePrefix(filename: string): number | undefined {
  return reflectApply(mapGet, lineOnePrefix, [filename]) as number | undefined;
}

/**
 * A first-line `-->` (behind whitespace or one-line block comments) is a
 * comment only at the start of input or after a line terminator; behind the
 * shared-line prefix it would be an operator. `//>` is the same comment.
 */
const LEADING_HTML_CLOSE =
  /^(?:[\t\v\f \u00a0\ufeff\p{Zs}]|\/\*(?:[^*\n\r\u2028\u2029]|\*(?!\/))*\*\/)*-->/u;

function asWrappedBody(source: string): string {
  const lead = LEADING_HTML_CLOSE.exec(source)?.[0];
  if (lead === undefined) return source;
  return `${source.slice(0, lead.length - 3)}//>${source.slice(lead.length)}`;
}

/** Node's CommonJS wrapper parameters, in its order. */
const NODE_WRAPPER = 'exports,require,module,__filename,__dirname';
const NODE_PARAMS = NODE_WRAPPER.split(',');

/**
 * The source alone must be a function body (Node compileFunction): only then are its braces its
 * own, so no `}` of it can close the wrapper and run a line outside it. A single-line `filename`
 * is a line comment's text: the verdict is then the source's alone.
 */
export function assertCjsFunctionBody(source: string, filename: string): void {
  new HostFunction(...NODE_PARAMS, `${source}\n//# sourceURL=${filename}`);
}

/**
 * Node's `compileFunction` wrapper keeps every source line where it is. The
 * anonymous indirect-eval prefix shares the source's first line, so every
 * line keeps its native number; only line 1 columns move by the prefix
 * (compat modules.md "CJS stack positions"). The factory takes Node's five
 * wrapper arguments (its `arguments`); rifty's loader helpers are closed over
 * from `helpers`. Named as V8 renders Node's nameless wrapper called on
 * `module.exports`: `Object.<anonymous>`.
 */
export function compileCjsFactory(
  helpers: readonly string[],
  source: string,
  filename: string,
  childGlobal?: object,
  shifts: readonly number[] = [],
  bodyChecked = false,
): (...helperValues: unknown[]) => Factory {
  const sourceURL = `\n//# sourceURL=${filename}`;
  const multiline = /[\r\n\u2028\u2029]/.test(filename);
  // The wrapper text is never part of this check. `bodyChecked`: the source passed it ahead.
  if (!bodyChecked || multiline) assertCjsFunctionBody(source, filename);
  const body = asWrappedBody(source);
  // Child aliases are bound after the body so adding one costs no source columns.
  // V8 infers "eval" for the anonymous factory on the ordinary indirect-eval path.
  const returned = childGlobal ? 'this.eval=' : 'return    '; // Same width: line-1 columns match.
  const scope = embedderScope(source);
  const head = scope ? `with(arguments[${helpers.length}])${returned}` : returned;
  const tail = childGlobal ? `;let ${CHILD_GLOBALS}=this.globals;return this.eval;` : '';
  const wrapper = `${head}function(${NODE_WRAPPER}){`;
  const definition = `${wrapper}${body}\n}${tail}`;
  const prefix = `(function(${helpers.join(',')}){`;
  const outer = (
    multiline
      ? new HostFunction(...helpers, `${definition}${sourceURL}`)
      : indirectEval(`${prefix}${definition}})${sourceURL}`)
  ) as (...helperValues: unknown[]) => Factory;
  if (!multiline) {
    const prefixed = prefix.length + wrapper.length;
    reflectApply(mapSet, lineOnePrefix, [filename, prefixed]);
    setModuleFile(filename, filename, source);
    // Line 1 alone starts behind the prefix.
    setColumnShifts(
      filename,
      shifts.map((value, i) => (i % 3 === 1 && shifts[i - 1] === 1 ? value + prefixed : value)),
    );
  }
  return (...helperValues) => {
    const factory = childGlobal
      ? outer.call({ __proto__: null, globals: childGlobal }, ...helperValues, scope)
      : outer(...helperValues, scope);
    if (!multiline) objectDefineProperty(factory, 'name', { value: 'Object.<anonymous>' });
    return factory;
  };
}
