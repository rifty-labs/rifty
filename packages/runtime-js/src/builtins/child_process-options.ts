/** The option and argument checks every `child_process` start shares (Node 24.16.0 `lib/child_process.js`). */

import { bytesToString } from '@riftydev/io';
import { invalidArgTypeMessage, invalidArgValue } from '../internal/node-received.ts';
import { fileURLToPathPosix, isNodeUrl } from '../internal/posix-file-url.ts';
import { RIFTY_ACCOUNT } from './machine-identity.ts';

function invalidType(name: string, expected: string | string[], value: unknown): TypeError {
  return Object.assign(new TypeError(invalidArgTypeMessage(name, expected, value)), {
    code: 'ERR_INVALID_ARG_TYPE',
  });
}

/** `validateString` + `validateArgumentNullCheck`. */
export function validateChildString(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw invalidType(name, 'string', value);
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

/** `getValidatedPath`: a string, bytes, or a `file:` URL as the path it names. */
export function childPath(value: unknown, name: string): string | Uint8Array {
  const path = isNodeUrl(value) ? fileURLToPathPosix(value) : value;
  if (typeof path !== 'string' && !(path instanceof Uint8Array)) {
    throw invalidType(name, ['string', 'Buffer', 'URL'], path);
  }
  if (typeof path === 'string' ? path.includes('\0') : path.includes(0)) {
    throw invalidArgValue(name, path, 'must be a string, Uint8Array, or URL without null bytes');
  }
  return path;
}

/** `options.cwd`; `bytes`: the synchronous forms start in a `Buffer`'s path, the others ignore it. */
export function childCwd(cwd: unknown, bytes: boolean): string | undefined {
  if (cwd === undefined || cwd === null) return undefined;
  const path = childPath(cwd, 'options.cwd');
  if (typeof path === 'string') return path;
  return bytes ? bytesToString(path, 'utf8') : undefined;
}

export interface ChildIdentityOptions {
  readonly uid?: unknown;
  readonly gid?: unknown;
  readonly argv0?: unknown;
}

export function validateChildAccount({ uid, gid }: ChildIdentityOptions): void {
  for (const [name, id] of [
    ['options.uid', uid],
    ['options.gid', gid],
  ] as const) {
    if (id != null && id !== ((id as number) | 0)) throw invalidType(name, 'int32', id);
  }
}

export function validateChildArgv0({ argv0 }: ChildIdentityOptions): void {
  if (argv0 != null) validateChildString(argv0, 'options.argv0');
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
