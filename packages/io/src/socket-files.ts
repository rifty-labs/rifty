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

const ends = new Map<() => void, (() => boolean) | undefined>();
/** Closes the ended program's sockets, so that its peers hear it now. */
export function endSockets(): void {
  for (const [end, takes] of ends) if (takes === undefined || takes()) end();
}
/** Net's: `end` runs with every {@link endSockets} that `takes` it, until the returned call; without `takes` with each. */
export function registerSocketEnd(end: () => void, takes?: () => boolean): () => void {
  ends.set(end, takes);
  return () => void ends.delete(end);
}
