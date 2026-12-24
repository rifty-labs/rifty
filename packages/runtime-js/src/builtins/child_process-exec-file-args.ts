/** `execFile` argument normalization and validation, in Node's order and error shapes. */

import { NotImplementedError } from '@riftydev/io';
import type { NodeIpcSerialization } from '../internal/node-ipc-serialization.ts';
import { invalidArgType } from '../internal/node-received.ts';
import type { BufferedExecutionCallback } from './child_process-output.ts';
import type { SpawnStdio } from './child_process-worker.ts';

export interface SpawnOptions {
  cwd?: string;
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
  /** Internal flag set by `fork()` to enable IPC. */
  __fork?: boolean;
  /** Internal: fork's compiled startup tokens (ADR-0449). */
  __execArgv?: readonly string[];
}

export interface ExecOptions extends SpawnOptions {
  encoding?: string | null;
  maxBuffer?: number;
}

export interface ExecFileOptions extends ExecOptions {
  argv0?: string;
  gid?: number;
  uid?: number;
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
  return { args, options, callback: resolvedCallback };
}

export function validateExecFileOptions(value: unknown): asserts value is ExecFileOptions {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidArgType('"options" argument', 'of type object', value);
  }
}

export function validateExecFileString(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string')
    throw invalidArgType(`"${name}" argument`, 'of type string', value);
  if (value.includes('\0')) {
    throw Object.assign(
      new TypeError(`The argument '${name}' must be a string without null bytes`),
      {
        code: 'ERR_INVALID_ARG_VALUE',
      },
    );
  }
}

export function validateExecFilePlatformOptions(options: ExecFileOptions): void {
  if (options.cwd !== undefined && options.cwd !== null && typeof options.cwd !== 'string') {
    throw invalidArgType(
      '"options.cwd" property',
      'of type string or an instance of Buffer or URL',
      options.cwd,
    );
  }
  if (options.env !== undefined && options.env !== null && typeof options.env !== 'object') {
    throw invalidArgType('"options.env" property', 'of type object', options.env);
  }
  for (const [name, value] of [
    ['argv0', options.argv0],
    ['gid', options.gid],
    ['uid', options.uid],
  ] as const) {
    if (value != null) throw new NotImplementedError(`child_process.execFile.${name}`);
  }
  if (options.signal === null) {
    throw invalidArgType('"options.signal" property', 'an instance of AbortSignal', options.signal);
  }
}
