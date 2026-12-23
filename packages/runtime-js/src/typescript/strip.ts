/**
 * Node v24.16.0 `lib/internal/modules/typescript.js`: strips a module's types, and
 * `module.stripTypeScriptTypes`. Without the compile cache, which rifty has none of.
 */
import { Buffer } from '../builtins/buffer.ts';
import { publicNodeProcess } from '../builtins/process-public.ts';
import { invalidArgType, invalidArgValue } from '../internal/node-received.ts';
import { nodeError, validators } from '../internal/node-validators.ts';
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

function processTypeScript(source: string, options: AmaroOptions): string {
  const transformSync = amaro();
  let output: ReturnType<typeof transformSync>;
  try {
    output = transformSync(source, options);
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
  if (output.map)
    return `${output.code}\n\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(output.map).toString('base64')}`;
  return output.code;
}

/** A module's JavaScript: its types replaced by spaces, so every position is the source's. */
export function stripModuleTypes(source: string, filename: string): string {
  if (reflectApply(regExpTest, UNDER_NODE_MODULES, [filename]) as boolean)
    throw new ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING(filename);
  return processTypeScript(source, { mode: 'strip-only', sourceMap: false, filename });
}

let warned = false;

export function stripTypeScriptTypes(
  code: string,
  options: {
    readonly mode?: 'strip' | 'transform';
    readonly sourceMap?: boolean;
    readonly sourceUrl?: string;
  } = {},
): string {
  if (!warned) {
    warned = true;
    (publicNodeProcess() as { emitWarning(text: string, type: string): void }).emitWarning(
      'stripTypeScriptTypes is an experimental feature and might change at any time',
      'ExperimentalWarning',
    );
  }
  validators.validateString(code, 'code');
  validators.validateObject(options, 'options');
  const { mode = 'strip', sourceMap = false, sourceUrl = '' } = options;
  if (mode !== 'strip' && mode !== 'transform')
    throw invalidArgValue('options.mode', mode, "must be one of: 'strip', 'transform'");
  if (typeof sourceMap !== 'boolean')
    throw invalidArgType('"options.sourceMap" property', 'of type boolean', sourceMap);
  validators.validateString(sourceUrl, 'options.sourceUrl');
  if (mode === 'strip' && sourceMap)
    throw invalidArgValue('options.sourceMap', sourceMap, 'must be one of: false, undefined');
  const stripped = processTypeScript(code, {
    mode: mode === 'strip' ? 'strip-only' : mode,
    sourceMap,
    filename: sourceUrl,
  });
  return sourceUrl && !sourceMap ? `${stripped}\n\n//# sourceURL=${sourceUrl}` : stripped;
}
