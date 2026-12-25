/** `module.stripTypeScriptTypes` of Node v24.16.0 (`lib/internal/modules/typescript.js`). */
import { Buffer } from '../builtins/buffer.ts';
import { publicNodeProcess } from '../builtins/process-public.ts';
import { invalidArgType, invalidArgValue } from '../internal/node-received.ts';
import { validators } from '../internal/node-validators.ts';
import { processTypeScript } from './strip.ts';

/** One per `node:module`, so per program: each warns once, also where programs share a realm. */
export function createStripTypeScriptTypes() {
  let warned = false;
  return function stripTypeScriptTypes(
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
    const { code: output, map } = processTypeScript(code, {
      mode: mode === 'strip' ? 'strip-only' : mode,
      sourceMap,
      filename: sourceUrl,
    });
    if (map)
      return `${output}\n\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString('base64')}`;
    return sourceUrl && !sourceMap ? `${output}\n\n//# sourceURL=${sourceUrl}` : output;
  };
}
