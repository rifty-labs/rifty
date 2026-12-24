/** What the shell says of a command it cannot start, and its status. */
import type { MissReason } from './command-resolver.ts';

/** Package managers that get a directed npm nudge instead of `command not found`. */
const PACKAGE_MANAGERS = new Set(['yarn', 'pnpm', 'bun']);

interface Miss {
  readonly status: number;
  readonly message: string;
  /** Its own words, not after the shell's name and line. */
  readonly bare?: true;
}

/** `path`: what `cmd` names from the current directory. */
export function commandMiss(
  cmd: string,
  reason: MissReason,
  at: { readonly dash: boolean; readonly exec: boolean; readonly path: string },
): Miss {
  if (PACKAGE_MANAGERS.has(cmd)) {
    const message = `${cmd}: not available — rifty wires npm (try: npm install …)`;
    return { status: 127, message, bare: true };
  }
  const { dash, exec, path } = at;
  const direct = cmd.includes('/');
  const loop = 'Too many levels of symbolic links';
  if (dash) {
    const denied = reason === 'directory';
    const why = denied ? 'Permission denied' : reason === 'loop' ? loop : 'not found';
    const status = denied && (direct || exec) ? 126 : 127;
    return { status, message: `${exec ? 'exec: ' : ''}${cmd}: ${why}` };
  }
  if (exec) {
    if (!direct) return { status: 127, message: `exec: ${cmd}: not found` };
    if (reason === 'directory') return { status: 126, message: `${path}: Is a directory` };
    if (reason === 'loop') return { status: 126, message: `${path}: ${loop}` };
    return { status: 127, message: `${path}: No such file or directory` };
  }
  switch (direct ? reason : 'bare') {
    case 'missing-path':
      return { status: 127, message: `${cmd}: No such file or directory`, bare: true };
    case 'loop':
      return { status: 126, message: `${cmd}: ${loop}`, bare: true };
    case 'not-directory':
      return { status: 126, message: `${cmd}: Not a directory`, bare: true };
    case 'directory':
      return { status: 126, message: `${cmd}: is a directory`, bare: true };
    case 'bare':
      return { status: 127, message: `${cmd}: command not found`, bare: true };
  }
}
