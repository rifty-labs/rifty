/** `execFile` argument normalization and validation, in Node's order and error shapes. */

import type { NodeIpcSerialization } from '../internal/node-ipc-serialization.ts';
import { invalidArgType } from '../internal/node-received.ts';
import { validateChildArgv0 } from './child_process-options.ts';
import type { BufferedExecutionCallback } from './child_process-output.ts';
import type { SpawnStdio } from './child_process-worker.ts';

export interface SpawnOptions {
  cwd?: string | URL | Uint8Array;
  env?: Record<string, string>;
  stdio?: SpawnStdio;
  silent?: boolean;
  serialization?: NodeIpcSerialization;
  execArgv?: unknown;
  /** `true` runs the command line through `/bin/sh -c`; a string names the shell. */
  shell?: boolean | string;
  timeout?: number;
  killSignal?: number | string;
  signal?: AbortSignal;
  gid?: number;
  uid?: number;
  /** Internal flag for fork startup arguments and stdio defaults. */
  __fork?: boolean;
  /** Internal: fork's compiled startup tokens (ADR-0449). */
  __execArgv?: readonly string[];
}

/** Options past `normalizeSpawnCall`. */
export type StartOptions = Omit<SpawnOptions, 'cwd'> & { cwd?: string };

export interface ExecOptions extends SpawnOptions {
  argv0?: string;
  encoding?: string | null;
  maxBuffer?: number;
}

export interface ExecFileOptions extends ExecOptions {
  windowsHide?: boolean;
  windowsVerbatimArguments?: boolean;
}

export function normalizeExecFileArguments(
  argsOrOptions: string[] | ExecFileOptions | BufferedExecutionCallback | null | undefined,
  optionsOrCallback: ExecFileOptions | BufferedExecutionCallback | null | undefined,
  callback: BufferedExecutionCallback | null | undefined,
): {
  readonly args: string[];
  readonly options: ExecFileOptions;
  readonly callback: BufferedExecutionCallback | null | undefined;
} {
  let args: string[] = [];
  let options: ExecFileOptions = {};
  let resolvedCallback = callback;

  if (Array.isArray(argsOrOptions)) {
    args = [...argsOrOptions];
    if (typeof optionsOrCallback === 'function') resolvedCallback = optionsOrCallback;
    else if (optionsOrCallback !== null && optionsOrCallback !== undefined) {
      validateExecFileOptions(optionsOrCallback);
      options = optionsOrCallback;
    }
  } else if (typeof argsOrOptions === 'function') {
    resolvedCallback = argsOrOptions;
  } else if (argsOrOptions !== null && argsOrOptions !== undefined) {
    if (typeof argsOrOptions !== 'object') {
      throw invalidArgType('"args" argument', 'of type object', argsOrOptions);
    }
    validateExecFileOptions(argsOrOptions);
    options = argsOrOptions;
    resolvedCallback =
      typeof optionsOrCallback === 'function'
        ? optionsOrCallback
        : (optionsOrCallback as BufferedExecutionCallback | null | undefined);
  } else if (typeof optionsOrCallback === 'function') {
    resolvedCallback = optionsOrCallback;
  } else if (optionsOrCallback !== null && optionsOrCallback !== undefined) {
    validateExecFileOptions(optionsOrCallback);
    options = optionsOrCallback;
  }

  if (resolvedCallback !== null && resolvedCallback !== undefined) {
    if (typeof resolvedCallback !== 'function') {
      throw invalidArgType('"callback" argument', 'of type function', resolvedCallback);
    }
  }
  // As Node: checked here; `execFile` never hands it to `spawn`.
  validateChildArgv0(options);
  return { args, options, callback: resolvedCallback };
}

export function validateExecFileOptions(value: unknown): asserts value is ExecFileOptions {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidArgType('"options" argument', 'of type object', value);
  }
}

export function validateExecFilePlatformOptions(options: ExecFileOptions): void {
  if (options.env !== undefined && options.env !== null && typeof options.env !== 'object') {
    throw invalidArgType('"options.env" property', 'of type object', options.env);
  }
}
