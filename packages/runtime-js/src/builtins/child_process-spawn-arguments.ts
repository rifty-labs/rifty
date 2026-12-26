/**
 * The front of Node's `normalizeSpawnArguments` (`spawn`, `spawnSync`): the
 * call form, the argument and option checks, `cwd` as a path, `shell` as a
 * truthiness test, DEP0190, and the child's env as `${key}=${value}` pairs.
 */

import { loadBuiltin } from '@riftydev/io';
import { invalidArgType } from '../internal/node-received.ts';
import {
  type ChildIdentityOptions,
  childCwd,
  validateChildAccount,
  validateChildArgs,
  validateChildArgv0,
  validateChildFile,
  validateChildString,
} from './child_process-options.ts';
import { validatedPath } from './fs-arguments.ts';

interface CallOptions extends ChildIdentityOptions {
  readonly cwd?: string | URL | Uint8Array | null;
  readonly shell?: unknown;
}

/** The call's options, `cwd` as the path the child starts in. */
export type Normalized<O> = Omit<O, 'cwd'> & { readonly cwd?: string };

let shellArgsWarned = false;

/**
 * `spawn(file, args?, options?)` or `spawn(file, options)`; a truthy `shell`
 * turns the call into `<shell> -c '<file args…>'`. `sync`: `spawnSync`'s reading of `cwd`.
 */
export function normalizeSpawnCall<O extends CallOptions>(
  file: string,
  argsOrOptions: unknown,
  maybeOptions: O | undefined,
  sync: boolean,
): { readonly file: string; readonly args: string[]; readonly options: Normalized<O> } {
  validateChildFile(file);
  let args: string[];
  let options: unknown = maybeOptions;
  if (Array.isArray(argsOrOptions)) {
    args = argsOrOptions.slice();
  } else if (argsOrOptions === null || argsOrOptions === undefined) {
    args = [];
  } else if (typeof argsOrOptions !== 'object') {
    throw invalidArgType('"args" argument', 'of type object', argsOrOptions);
  } else {
    options = argsOrOptions;
    args = [];
  }
  validateChildArgs(args);
  if (options === undefined) options = {};
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw invalidArgType('"options" argument', 'of type object', options);
  }
  const given = options as O;
  const cwd = childCwd(given.cwd, sync);
  validateChildAccount(given);
  // The same object unless `cwd` changes: `spawnUnder` keys its found program by it.
  const opts = (cwd === given.cwd ? given : { ...given, cwd }) as Normalized<O>;
  const shell = given.shell;
  if (
    shell !== undefined &&
    shell !== null &&
    typeof shell !== 'boolean' &&
    typeof shell !== 'string'
  ) {
    throw invalidArgType('"options.shell" property', 'one of type boolean or string', shell);
  }
  validateChildArgv0(given);
  if (!shell) return { file, args, options: opts };
  if (typeof shell === 'string') validateChildString(shell, 'options.shell');
  if (args.length > 0 && !shellArgsWarned) {
    shellArgsWarned = true;
    const process = loadBuiltin('process') as unknown as {
      emitWarning(message: string, type: string, code: string): void;
    };
    process.emitWarning(
      'Passing args to a child process with shell option true can lead to security vulnerabilities, as the arguments are not escaped, only concatenated.',
      'DeprecationWarning',
      'DEP0190',
    );
  }
  return {
    file: typeof shell === 'string' ? shell : '/bin/sh',
    args: ['-c', [file, ...args].join(' ')],
    options: { ...opts, shell: false },
  };
}

/** The front of Node's `fork(modulePath[, args][, options])`; an absent `args` may give its place to the options. */
export function forkArguments<O extends object>(
  modulePath: unknown,
  argsOrOptions: unknown,
  maybeOptions: O | undefined,
): { readonly args: string[]; readonly options: O } {
  const file = validatedPath(modulePath, 'modulePath');
  let args: readonly string[] = [];
  let options: unknown = maybeOptions;
  if (Array.isArray(argsOrOptions)) args = argsOrOptions;
  else if (typeof argsOrOptions === 'object') options = argsOrOptions ?? options;
  else if (argsOrOptions !== undefined) {
    throw invalidArgType('"args" argument', 'an instance of Array', argsOrOptions);
  }
  options ??= {};
  if (typeof options !== 'object' || Array.isArray(options)) {
    throw invalidArgType('"options" argument', 'of type object', options);
  }
  return { args: [file, ...args], options: options as O };
}
