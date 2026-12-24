import type { TwinSubstitutionHook } from './twin-substitution.ts';

/**
 * TypeScript 7's `lib/tsc.js` replaces the process with `@typescript/typescript-<platform>`'s
 * `tsc` (`process.execve`). Its wasip1 twin has the same program as `lib/tsc.wasm` and no launcher:
 * this is it, the program running in the process that would have become it (ADR-0614).
 */
const LAUNCHER = `import { readFileSync } from 'node:fs';
import { WASI } from 'node:wasi';

const args = process.argv.slice(2);
const watch = args.findIndex((arg) => /^--?w(?:atch)?$/i.test(arg));
if (watch >= 0 && args[watch + 1] !== 'false') {
  const error = new Error('Not implemented: typescript.tsc.watch (the wasip1 build has no file watcher)');
  error.name = 'NotImplementedError';
  throw error;
}
const env = { ...process.env, PWD: process.cwd() };
// Go's wasip1 build cannot ask whether stdout is a terminal. The native binary colours one so.
if (process.stdout.isTTY && !env.NO_COLOR && !env.FORCE_COLOR && env.TERM !== 'dumb') {
  env.FORCE_COLOR = '1';
}
const wasi = new WASI({
  version: 'preview1',
  args: ['tsc', ...args],
  env,
  preopens: { '/': '/' },
});
const tsc = new WebAssembly.Module(readFileSync(new URL('../lib/tsc.wasm', import.meta.url)));
// As after execve, the program that imported this runs no 'exit' listener.
process.reallyExit(wasi.start(new WebAssembly.Instance(tsc, wasi.getImportObject())));
`;

interface Scope {
  readonly dir: string;
  readonly pkg: { readonly name?: string };
}

/** The twin entry's source; `undefined` for every other module, a copy the user installed included. */
export function tscTwinSource(
  scope: Scope,
  path: string,
  hook?: TwinSubstitutionHook,
): string | undefined {
  return scope.pkg.name === '@typescript/typescript-wasip1-wasm' &&
    path === `${scope.dir}/dist/index.js` &&
    hook?.owns?.(scope)
    ? LAUNCHER
    : undefined;
}
