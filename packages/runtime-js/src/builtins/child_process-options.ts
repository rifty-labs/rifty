/** The checks every `child_process` start shares (Node 24.16.0 `lib/child_process.js`). */

import { invalidArgType, invalidArgValue } from '../internal/node-received.ts';
import { validatedPath } from './fs-arguments.ts';
import { RIFTY_ACCOUNT } from './machine-identity.ts';

function validateChildString(
  value: unknown,
  name: string,
  kind: 'argument' | 'property' = 'argument',
): asserts value is string {
  if (typeof value !== 'string') throw invalidArgType(`"${name}" ${kind}`, 'of type string', value);
  if (value.includes('\0')) {
    throw invalidArgValue(name, value, 'must be a string without null bytes');
  }
}

export function validateChildFile(file: unknown): asserts file is string {
  validateChildString(file, 'file');
  if (file === '') throw invalidArgValue('file', file, 'cannot be empty');
}

/** `exec` and `execSync`: Node hands the line on as `file`. */
export function validateChildLine(command: unknown): asserts command is string {
  validateChildString(command, 'command');
  validateChildFile(command);
}

/** As Node, a non-string argument passes: the child gets its text. */
export function validateChildArgs(args: readonly unknown[]): void {
  for (const [index, arg] of args.entries()) {
    if (typeof arg === 'string') validateChildString(arg, `args[${index}]`);
  }
}

/** `options.cwd` as a path. Node's asynchronous forms check a `Buffer` and then ignore it. */
export function childCwd(cwd: unknown, sync: boolean): string | undefined {
  if (cwd === undefined || cwd === null) return undefined;
  const path = validatedPath(cwd, 'options.cwd');
  return sync || !(cwd instanceof Uint8Array) ? path : undefined;
}

export interface ChildIdentityOptions {
  readonly uid?: unknown;
  readonly gid?: unknown;
  readonly argv0?: unknown;
}

export function validateChildAccount({ uid, gid }: ChildIdentityOptions): void {
  for (const [name, id] of [
    ['uid', uid],
    ['gid', gid],
  ] as const) {
    if (id != null && id !== ((id as number) | 0))
      throw invalidArgType(`"options.${name}" property`, 'int32', id);
  }
}

export function validateChildArgv0({ argv0 }: ChildIdentityOptions): void {
  if (argv0 != null) validateChildString(argv0, 'options.argv0', 'property');
}

/** What `setgid`, then `setuid` answer this machine's account: its own ids only (it is not root). */
export function accountStartFailure({ uid, gid }: ChildIdentityOptions): 'EPERM' | 'EINVAL' | null {
  for (const [id, own] of [
    [gid, RIFTY_ACCOUNT.gid],
    [uid, RIFTY_ACCOUNT.uid],
  ]) {
    if (id != null && id !== own) return id === -1 ? 'EINVAL' : 'EPERM';
  }
  return null;
}
