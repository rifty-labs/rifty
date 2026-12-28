/** What a `node -e`/`-p` source has beyond a program's globals (Node `internal/main/eval_string`). */
import { joinPath } from '@riftydev/vfs/internal';
import { NODE_EVAL_BUILTIN_GLOBALS } from '../internal/node-process-globals.ts';
import { fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import type { ResolvedModule } from './resolved-module-read.ts';

/** An ES module's source as `<cwd>/[eval1]`. Not the process's main: `import.meta.main` is false. */
export const nodeEvalModule = (source: string, cwd: string): ResolvedModule => ({
  id: joinPath(cwd, '[eval1]'),
  // Node resolves the name against the directory's URL: its brackets stay.
  url: `${fileURLFromResolvedPath(joinPath(cwd, '-')).href.slice(0, -1)}[eval1]`,
  kind: 'esm',
  source: source.replace(/^#!.*/, ''),
  packageRoot: null,
});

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
