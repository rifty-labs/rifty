import { pageWork } from './util/async-owner.ts';

/** Where a path socket's name lives: the program's file system (ADR-0660). `fs` registers it; net sits below. */
export interface SocketFiles {
  /** Creates the entry for socket `id` and returns its absolute path. Throws an error with a system `code`. */
  bind(path: string, id: string, open: { readable: boolean; writable: boolean }): string;
  /** The socket bound at `path`; `undefined` for a file that is none. Throws as `bind`. */
  at(path: string): string | undefined;
  /** Whatever is there now, as libuv does. */
  unlink(absolute: string): void;
}

export let socketFiles: SocketFiles | undefined;
export function registerSocketFiles(files: SocketFiles): void {
  socketFiles = files;
}

const ends = new Set<() => void>();
/** Closes the ended program's sockets, so that its peers hear it now. */
export function endSockets(): void {
  for (const end of ends) end();
}
/** Net's: `end` runs with every {@link endSockets}, until the returned call. The no-COI page's sockets end with no program (ADR-0748). */
export function registerSocketEnd(end: () => void): () => void {
  if (pageWork()) return () => {};
  ends.add(end);
  return () => void ends.delete(end);
}
