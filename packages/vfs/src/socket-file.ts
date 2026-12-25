/**
 * The entry of a bound path socket (ADR-0660): a link no walk follows. The store keeps it, moves it,
 * removes it and refuses a second one at its path as any link; the namespace view shows a socket.
 */
import type { FsStat } from './stat-metadata.ts';

const TARGET = '/proc/rifty-socket/';

/** `id` names the socket to its realm's listeners, never to a program. */
export const socketTarget = (id: string, mode: number): string =>
  `${TARGET}${mode.toString(8)}/${id}`;

export const isSocketTarget = (target: string): boolean => target.startsWith(TARGET);

/** `lstat` of a link, or of the socket its target says it is. */
export function socketStat(link: FsStat, target: string): FsStat {
  if (!isSocketTarget(target)) return link;
  const [mode = '', socket = ''] = target.slice(TARGET.length).split('/');
  return { ...link, isSymbolicLink: false, size: 0, mode: Number.parseInt(mode, 8), socket };
}
