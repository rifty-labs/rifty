/**
 * What a `node -e`/`-p`/stdin source runs as: Node v24.16.0 `internal/main/eval_string` and
 * `evalTypeScript`, `evalTypeScriptModuleEntryPoint` of `internal/process/execution`. JavaScript
 * runs as written; only a text that is none is stripped.
 */
import { NotImplementedError } from '@riftydev/io';
import type { NodeStartupOptions } from '../internal/node-startup-options.ts';
import { stripModuleTypes } from '../typescript/strip.ts';
import { isBrokenEsModule, parsesAsJavaScriptScript } from './node-eval-error.ts';
import { detectJavaScriptKind } from './resolver-profile.ts';

export interface NodeEvalProgram {
  readonly source: string;
  readonly module: boolean;
  /** Why the text is no TypeScript either: Node prints it beside the JavaScript error. */
  readonly refusal?: string;
}

/** Node's name for the text, one from stdin included. */
const strip = (source: string) => stripModuleTypes(source, '[eval]');

export function nodeEvalProgram(
  source: string,
  { inputType, typeScript }: Pick<NodeStartupOptions, 'inputType' | 'typeScript'>,
  /** The host runs ES module source. */
  esModule: boolean,
): NodeEvalProgram {
  if (inputType === 'module') return { source, module: true };
  if (typeScript !== false && inputType?.endsWith('-typescript'))
    return { source: strip(source), module: inputType === 'module-typescript' };
  if (inputType !== undefined || parsesAsJavaScriptScript(source)) return { source, module: false };
  // Node's detection for eval source has no CommonJS wrapper: a script that redeclares `module`
  // or `require` stays one.
  const whole = (text: string) =>
    esModule &&
    !parsesAsJavaScriptScript(text) &&
    detectJavaScriptKind(undefined, text, true) === 'esm';
  if (whole(source)) return { source, module: true };
  const module = esModule && isBrokenEsModule(source);
  if (typeScript === false) return { source, module };
  let stripped: string;
  try {
    stripped = strip(source);
  } catch (error) {
    const { code, message } = error as { readonly code?: unknown; readonly message: string };
    if (code === 'ERR_INVALID_TYPESCRIPT_SYNTAX' || code === 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX')
      return { source, module, refusal: message };
    // A host without the stripper cannot tell TypeScript from broken JavaScript.
    if (error instanceof NotImplementedError)
      return { source, module, refusal: `If this is TypeScript: ${message}` };
    throw error;
  }
  return {
    source: stripped,
    module: module || whole(stripped) || (esModule && isBrokenEsModule(stripped)),
  };
}
