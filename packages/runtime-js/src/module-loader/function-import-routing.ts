import type { Program } from 'acorn';
import { maskSource } from '../builtins/host-async-hold.ts';
import { runtimeProxy } from '../internal/proxy-identity.ts';
import {
  asyncToken,
  collectAsyncContextWraps,
  installMark,
  parseNotingAsync,
} from './async-context-rewrite.ts';
import { ModuleLoadError } from './errors.ts';
import { applyEdits } from './esm-edits.ts';
import { collectRoutingEdits } from './function-construct-sites.ts';
// Installs what an `eval` of a constructed function calls (`asyncContext.e`).
import './script-rewrite.ts';

export type DynamicImport = (specifier: unknown) => Promise<Record<string, unknown>>;
type Compile = (args: readonly string[]) => unknown;

// `eval`: its literal text may spell `import` with an escape.
const routingToken = /\b(?:import|eval)\b/;
// biome-ignore lint/security/noGlobalEval: a constructed function's scope is the global one.
const indirectEval = eval;
const { apply, construct } = Reflect;
const { getPrototypeOf, setPrototypeOf } = Object;

/** What a constructor compiles: the head of its source text (ECMA-262 CreateDynamicFunction). */
export type FunctionKind = 'function' | 'async function' | 'function*' | 'async function*';

/**
 * `target` (a realm's `Function`, `AsyncFunction`, …) whose compiled `import()` goes to
 * `dynamicImport` and whose async code keeps its frame; any other source is the engine's own.
 * `current`: what the global `Function` is at the call, `target` unless the guest replaced it.
 */
export function routeConstructor<F extends FunctionConstructor>(
  target: F,
  kind: FunctionKind,
  dynamicImport: DynamicImport,
  baseId: string,
  current: () => FunctionConstructor = () => target,
  /** `import()` in text an `eval` of the constructed function compiles goes there too, not to the engine. */
  evals = true,
): F {
  const routed: F = runtimeProxy(target, {
    apply(_target, self, args) {
      const own = current();
      if (own !== target) return apply(own, self, args);
      return compile(args, (sources) => apply(target, self, sources));
    },
    construct(_target, args, newTarget) {
      const own = current();
      if (own !== target) return construct(own, args, newTarget === routed ? own : newTarget);
      return compile(args, (sources) => construct(target, sources, newTarget)) as object;
    },
  });
  return routed;

  function compile(args: readonly unknown[], native: Compile): unknown {
    const sources = args.map((arg) => `${arg}`);
    // The engine's own function first: its SyntaxError is Node's.
    const compiled = native(sources);
    if (
      !kind.startsWith('async') &&
      !sources.some((source) => routingToken.test(source) || asyncToken.test(source))
    )
      return compiled;
    const routed = compileRouted(sources, kind, dynamicImport, baseId, evals);
    if (routed === undefined) return compiled;
    // The engine's function holds what `new.target` and the source text gave it.
    setPrototypeOf(routed, getPrototypeOf(compiled));
    maskSource(routed, compiled as object);
    return routed;
  }
}

/** The constructed function rewritten; undefined when nothing in it is. */
function compileRouted(
  sources: readonly string[],
  kind: FunctionKind,
  dynamicImport: DynamicImport,
  baseId: string,
  evals: boolean,
): object | undefined {
  const body = sources.length === 0 ? '' : sources[sources.length - 1];
  const text = `${kind} anonymous(${sources.slice(0, -1).join(',')}\n) {\n${body}\n}`;
  let program: Program;
  let suspending: readonly object[];
  try {
    ({ program, suspending } = parseNotingAsync(text, {
      ecmaVersion: 'latest',
      sourceType: 'script',
    }));
  } catch (error) {
    throw new ModuleLoadError(
      'SYNTAX_ERROR',
      baseId,
      `Failed to parse Function constructor body for ${baseId}: ${(error as Error).message}`,
      baseId,
    );
  }
  let helper = '__riftyDynamicImport';
  for (let n = 1; text.includes(helper); n++) helper = `__riftyDynamicImport${n}`;
  const edits = collectRoutingEdits(program, {
    dynamicImport: helper,
    evalImport: evals ? helper : undefined,
    evalIn: text,
    sloppy: true,
  });
  const { wraps } = collectAsyncContextWraps(suspending, text);
  if (edits.length === 0 && wraps.length === 0) return undefined;
  // One line before the text: the body's lines keep the numbers Node gives them.
  const { body: rewritten } = applyEdits(text, [wraps, edits]);
  installMark(text, wraps);
  installMark(text, edits);
  const factory = indirectEval(`(function(${helper}){return ${rewritten}})`);
  return (factory as (importer: DynamicImport) => object)(dynamicImport);
}
