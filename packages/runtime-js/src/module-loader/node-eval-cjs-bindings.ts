/** The CommonJS names `node -e` puts on the global object. */
import { NODE_EVAL_CJS_BINDINGS } from '../internal/node-process-globals.ts';
import type { CjsRequire } from './cjs.ts';
import type { NodeEvalName } from './node-eval-error.ts';
import type { CjsModule } from './registry.ts';

const objectDefinePropertyPrimordial = Object.defineProperty;

export function installNodeEvalCjsBindings(
  moduleObject: CjsModule,
  require: CjsRequire,
  name: NodeEvalName,
): void {
  const values = {
    require,
    module: moduleObject,
    exports: moduleObject.exports,
    __filename: name,
    __dirname: '.',
  } satisfies Record<(typeof NODE_EVAL_CJS_BINDINGS)[number], unknown>;
  for (const key of NODE_EVAL_CJS_BINDINGS) {
    const value = values[key];
    objectDefinePropertyPrimordial(globalThis, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
}
