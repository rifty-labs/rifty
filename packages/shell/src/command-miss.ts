/** What the shell says of a command it cannot start, and its status. */
import type { Call } from './builtin.ts';
import type { MissReason } from './command-resolver.ts';
import { suggestCommandName } from './command-suggestion.ts';
import { resolve } from './commands/_shared.ts';
import { writerOf } from './fds.ts';

/** Package managers that get a directed npm nudge instead of `command not found`. */
const PACKAGE_MANAGERS = new Set(['yarn', 'pnpm', 'bun']);

interface Miss {
  readonly status: number;
  readonly message: string;
  /** Its own words, not after the shell's name and line. */
  readonly bare?: true;
}

/** `path`: what `cmd` names from the current directory. */
function commandMiss(
  cmd: string,
  reason: MissReason,
  at: { readonly dash: boolean; readonly exec: boolean; readonly path: string },
): Miss {
  const { dash, exec, path } = at;
  if (!exec && PACKAGE_MANAGERS.has(cmd)) {
    const message = `${cmd}: not available — rifty wires npm (try: npm install …)`;
    return { status: 127, message, bare: true };
  }
  const direct = cmd.includes('/');
  const loop = 'Too many levels of symbolic links';
  if (dash) {
    // `directory`: its search found nothing to start (127 by name); `denied`: its start failed.
    const denied = reason === 'directory' || reason === 'denied';
    const why = denied ? 'Permission denied' : reason === 'loop' ? loop : 'not found';
    const status = reason === 'denied' || (denied && (direct || exec)) ? 126 : 127;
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
    case 'denied':
      return { status: 126, message: `${cmd}: Permission denied`, bare: true };
    case 'bare':
      return { status: 127, message: `${cmd}: command not found`, bare: true };
  }
}

/** Its diagnostic is written; `names`: the commands there are. */
export function reportMiss(
  { name, state, fds, where, report }: Call,
  reason: MissReason,
  dash: boolean,
  exec: boolean,
  names: () => readonly string[],
): number {
  const path = name.includes('/') ? resolve(state.cwd, name) : name;
  const { status, message, bare } = commandMiss(name, reason, { dash, exec, path });
  // A dash's own command names no file `.` reads, a program it lacks does.
  if (!bare && (exec || where === '')) {
    report(message);
    return status;
  }
  const known = reason === 'bare' && message.endsWith(': command not found');
  const like =
    known &&
    suggestCommandName(
      name,
      names().filter((each) => each !== name),
    );
  const hint = like ? `Did you mean '${like}'?\n` : '';
  writerOf(fds, 2).write(`${where}${message}\n${hint}`);
  return status;
}
