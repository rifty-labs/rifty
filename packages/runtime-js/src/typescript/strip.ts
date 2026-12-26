/**
 * Node v24.16.0 `lib/internal/modules/typescript.js`: strips a module's types. Without the compile
 * cache, which rifty has none of. No import of `process.ts`: the fatal report reads a `.ts` through here.
 */
import { Buffer } from '@riftydev/io';
import { readActiveNodeProcess } from '../builtins/process-bootstrap-identity.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { nodeError } from '../internal/node-validators.ts';
import { type AmaroOptions, amaro } from './amaro.ts';

const syntaxError = (code: string) =>
  nodeError(SyntaxError, code, (_: Error, text: string) => text);
const ERR_INVALID_TYPESCRIPT_SYNTAX = syntaxError('ERR_INVALID_TYPESCRIPT_SYNTAX');
const ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX = syntaxError('ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX');
const ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING = nodeError(
  Error as unknown as TypeErrorConstructor,
  'ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING',
  (_: Error, filename: string) =>
    `Stripping types is currently unsupported for files under node_modules, for "${filename}"`,
);
const UNDER_NODE_MODULES = /^(?:.*)[\\/]node_modules[\\/]/;
const regExpTest = RegExp.prototype.test;
const reflectApply = Reflect.apply;

/** What amaro throws for a text it refuses. */
interface AmaroError {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly filename?: string;
  readonly startLine?: number;
  readonly snippet?: string;
}

/** The one call of amaro, its refusals as Node's errors. */
export function processTypeScript(
  source: string,
  options: AmaroOptions,
): { readonly code: string; readonly map?: string } {
  const transformSync = amaro();
  try {
    return transformSync(source, options);
  } catch (thrown) {
    const refused = thrown as AmaroError;
    const NodeError =
      refused?.code === 'UnsupportedSyntax'
        ? ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX
        : refused?.code === 'InvalidSyntax'
          ? ERR_INVALID_TYPESCRIPT_SYNTAX
          : undefined;
    // Not a verdict on the text: the module itself failed (Node: an internal assertion).
    if (NodeError === undefined) throw thrown;
    const error = new NodeError(refused.message as string);
    error.stack = `${refused.filename}:${refused.startLine}\n${refused.snippet}\n${error.stack}`;
    throw error;
  }
}

/** The program that was warned: its options, one record a program. */
let warned: object | undefined;
/** Node's `getTypeScriptParsingMode`, its warning at the first use. */
function parsingMode(): AmaroOptions['mode'] {
  const options = nodeStartupOptions();
  if (!options.transformTypes) return 'strip-only';
  if (warned !== options) {
    warned = options;
    const process = (readActiveNodeProcess() ?? globalThis.process) as {
      emitWarning(text: string, type: string, code?: string, ctor?: unknown): void;
    };
    process.emitWarning(
      'Transform Types is an experimental feature and might change at any time',
      'ExperimentalWarning',
      undefined,
      undefined,
    );
  }
  return 'transform';
}

/** Node `addSourceMap`: the comment its own source map reader then finds. */
function withSourceMap(code: string, map: string): string {
  const base64 = Buffer.from(map).toString('base64');
  return `${code}\n\n//# sourceMappingURL=data:application/json;base64,${base64}`;
}

/**
 * A module's JavaScript. Stripped types are replaced by spaces, so every position is the source's;
 * transformed code has its own, with a map under `--enable-source-maps`, which its option implies.
 */
export function stripModuleTypes(source: string, filename: string): string {
  if (reflectApply(regExpTest, UNDER_NODE_MODULES, [filename]) as boolean)
    throw new ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING(filename);
  const { sourceMaps: sourceMap } = nodeStartupOptions();
  const { code, map } = processTypeScript(source, { mode: parsingMode(), sourceMap, filename });
  return map ? withSourceMap(code, map) : code;
}
