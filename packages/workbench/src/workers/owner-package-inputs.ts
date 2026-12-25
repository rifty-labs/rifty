/** The project's own files, as an open and an install read them. */
import { lstatOrNull } from '../glue/vfs-entries.ts';
import type { OwnerVfsAuthority } from './owner-vfs-authority.ts';

export function optionalFile(authority: OwnerVfsAuthority, path: string): Uint8Array | null {
  return authority.statSyncOrNull(path)?.isFile === true ? authority.readFileBytesSync(path) : null;
}

export function lockValue(bytes: Uint8Array | null, root: string): unknown {
  if (bytes === null) return Object.freeze({ lockfileVersion: 3, packages: Object.freeze({}) });
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    throw new Error(`package lock is not UTF-8 in ${root}`, { cause: error });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`package lock is not valid JSON in ${root}`, { cause: error });
  }
}

/** What an install would do to the file a link names is not judged: the open installs nothing. */
export function assertInputsNotLinks(authority: OwnerVfsAuthority, root: string): void {
  for (const name of ['package.json', 'package-lock.json'])
    if (lstatOrNull(authority, `${root}/${name}`)?.isSymbolicLink)
      throw new Error(
        `${name} is a symbolic link; an open installs nothing then, npm install does`,
      );
}

/** npm reads both of these as "nothing to go by" and carries on; an open does not decide that. */
export function assertRestorableInputs(authority: OwnerVfsAuthority, root: string): void {
  if (!authority.existsSync(`${root}/package.json`)) throw new Error('package.json is missing');
  try {
    lockValue(optionalFile(authority, `${root}/package-lock.json`), root);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw Object.assign(
      new Error(`package-lock.json cannot be used and was left as it is: ${reason}`, { cause }),
      { code: 'EBROKENLOCK' },
    );
  }
}
