/**
 * What a `node -e`/`-p`/stdin source runs as: Node v24.16.0 `internal/main/eval_string` and
 * `evalTypeScript`, `evalTypeScriptModuleEntryPoint` of `internal/process/execution`. JavaScript
 * runs as written; only a text that is none is stripped.
 */
import { NotImplementedError } from '@riftydev/io';
import type { NodeStartupOptions } from '../internal/node-startup-options.ts';
import { stripModuleTypes } from '../typescript/strip.ts';
import { parsesAsJavaScriptScript } from './node-eval-error.ts';
import { detectJavaScriptKind, isBrokenEsModule } from './resolver-profile.ts';

export interface NodeEvalProgram {
  readonly source: string;
  readonly module: boolean;
  /** Node's main (`import.meta.main`): `evalModuleEntryPoint`'s, not `evalTypeScriptModuleEntryPoint`'s. */
  readonly main?: true;
  /** Why the text is no TypeScript either: Node prints it beside the JavaScript error. */
  readonly refusal?: string;
  /** No script by Node's `evalTypeScript`, which compiles before the `--import` preloads run. */
  readonly broken?: true;
  /** No ES module as written: stripped where Node compiles it, after the preloads. */
  readonly untried?: true;
}

/** Node's name for the text, one from stdin included. */
const strip = (source: string) => stripModuleTypes(source, '[eval]');

/** The JavaScript of a text that is none, or why it is no TypeScript either. */
function stripped(source: string): Pick<NodeEvalProgram, 'source' | 'refusal'> {
  try {
    return { source: strip(source) };
  } catch (error) {
    const { code, message } = error as { readonly code?: unknown; readonly message: string };
    if (code === 'ERR_INVALID_TYPESCRIPT_SYNTAX' || code === 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX')
      return { source, refusal: message };
    // A host without the stripper cannot tell TypeScript from broken JavaScript.
    if (error instanceof NotImplementedError)
      return { source, refusal: `If this is TypeScript: ${message}` };
    throw error;
  }
}

export function nodeEvalProgram(
  source: string,
  { inputType, stripTypes }: Pick<NodeStartupOptions, 'inputType' | 'stripTypes'>,
  /** The host runs ES module source. */
  esModule: boolean,
): NodeEvalProgram {
  if (inputType === 'module') return { source, module: true, main: true };
  if (stripTypes && inputType?.endsWith('-typescript')) {
    const module = inputType === 'module-typescript';
    return { source: strip(source), module, ...(module && { main: true }) };
  }
  if (inputType !== undefined || parsesAsJavaScriptScript(source)) return { source, module: false };
  // Node's detection for eval source has no CommonJS wrapper: a script that redeclares `module`
  // or `require` stays one.
  const isWhole = (text: string) =>
    esModule && detectJavaScriptKind(undefined, text, true) === 'esm';
  // Detected: Node's main only with no stripper (`evalTypeScript` tries the text first).
  const main = !stripTypes && ({ main: true } as const);
  if (isWhole(source)) return { source, module: true, ...main };
  if (esModule && isBrokenEsModule(source))
    return { source, module: true, ...main, ...(stripTypes && { untried: true }) };
  if (!stripTypes) return { source, module: false };
  const program = stripped(source);
  if (program.refusal !== undefined) return { ...program, module: false, broken: true };
  if (parsesAsJavaScriptScript(program.source)) return { ...program, module: false };
  const module = isWhole(program.source) || (esModule && isBrokenEsModule(program.source));
  return { ...program, module, broken: true };
}

/** The text its ES module loader takes. */
export const nodeEvalModule = (
  program: NodeEvalProgram,
): Pick<NodeEvalProgram, 'source' | 'refusal'> =>
  program.untried ? stripped(program.source) : program;
