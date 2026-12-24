/** What a `node -e`/`-p` source has beyond a program's globals (Node `internal/main/eval_string`). */
import { NODE_EVAL_BUILTIN_GLOBALS } from '../internal/node-process-globals.ts';

/**
 * `node -e 'console.log(os.EOL, path.sep)'`: every public builtin as a lazy global a script may
 * redeclare or assign as if it were not there. Not for a program on stdin, nor in a Worker.
 */
export function installNodeEvalBuiltinGlobals(load: (name: string) => unknown): void {
  const define = (name: string, get: () => unknown): void => {
    Object.defineProperty(globalThis, name, {
      get,
      set(value: unknown) {
        Reflect.deleteProperty(globalThis, name);
        Reflect.set(globalThis, name, value);
      },
      configurable: true,
      enumerable: false,
    });
  };
  for (const name of NODE_EVAL_BUILTIN_GLOBALS) {
    if (Object.hasOwn(globalThis, name)) continue;
    define(name, () => {
      const module = load(name);
      define(name, () => module);
      return module;
    });
  }
}

/** Node's text for a source that says `crypto`: the module there, not the WebCrypto global. */
export function nodeEvalSource(source: string, print: boolean): string {
  if (!/\bcrypto\b/u.test(source)) return source;
  return print
    ? `let crypto=require("node:crypto");{${source}}`
    : `(crypto=>{{${source}}})(require('node:crypto'))`;
}
