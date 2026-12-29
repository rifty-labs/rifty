/**
 * Node v24.16.0 `lib/internal/watch_mode/files_watcher.js` (MIT) as `--watch` uses it on Linux: a
 * watcher per file. Left out: owners of files (`--test`), an abort signal, one
 * watcher for a path inside another.
 */
import type { ChildProcess } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import type { FSWatcher } from 'node:fs';
import type { WatchHost } from './watch-program.ts';

type Message = Record<string, unknown> | null;

export class FilesWatcher {
  readonly #watchers = new Map<string, FSWatcher>();
  readonly #filteredFiles = new Set<string>();
  readonly #passthroughIPC: boolean;
  #debounceTimer: NodeJS.Timeout | undefined;
  #endIPC: (() => void) | undefined;

  constructor(
    private readonly host: WatchHost,
    private readonly filter: boolean,
    private readonly onChanged: () => void,
  ) {
    this.#passthroughIPC = Boolean(host.process.send);
  }

  #unwatch(handle: FSWatcher): void {
    (handle as EventEmitter).removeAllListeners();
    handle.close();
  }

  #onChange(trigger: string): void {
    if (this.filter && !this.#filteredFiles.has(trigger)) return;
    // The global's: the program, and its fake clock, is in a Worker of its own.
    globalThis.clearTimeout(this.#debounceTimer);
    this.#debounceTimer = globalThis.setTimeout(this.onChanged, 200);
    this.#debounceTimer.unref();
  }

  watchPath(path: string, recursive = true, throwIfNoEntry = true): void {
    if (this.#watchers.has(path)) return;
    const { fs, path: paths } = this.host;
    const handle = fs.watch(path, { recursive, throwIfNoEntry } as { recursive: boolean });
    handle.on('change', (_event, name) =>
      this.#onChange(recursive ? paths.resolve(path, `${name ?? ''}`) : path),
    );
    this.#watchers.set(path, handle);
  }

  filterFile(file: unknown, throwIfNoEntry = true): void {
    if (!file) return;
    this.watchPath(file as string, false, throwIfNoEntry);
    this.#filteredFiles.add(file as string);
  }

  /** A watcher that is itself a fork passes messages both ways. */
  #setupIPC(child: ChildProcess): void {
    const { process } = this.host;
    const parentToChild = (message: object) => void child.send(message);
    const childToParent = (message: unknown) => void process.send?.(message);
    process.on('message', parentToChild);
    child.on('message', childToParent);
    this.#endIPC = () => {
      process.off('message', parentToChild);
      child.off('message', childToParent);
    };
  }

  destroyIPC(): void {
    this.#endIPC?.();
    this.#endIPC = undefined;
  }

  watchChildProcessModules(child: ChildProcess): void {
    if (this.#passthroughIPC) this.#setupIPC(child);
    child.on('message', (message: Message) => {
      try {
        const required = message?.['watch:require'];
        const imported = message?.['watch:import'];
        if (Array.isArray(required)) for (const file of required) this.filterFile(file);
        if (Array.isArray(imported))
          for (const url of imported) this.filterFile(this.host.url.fileURLToPath(url as string));
      } catch {
        // Node: "Failed watching file. ignore": a builtin's URL, a file that is not there.
      }
    });
  }

  clearFileFilters(): void {
    this.#filteredFiles.clear();
  }

  clear(): void {
    for (const handle of this.#watchers.values()) this.#unwatch(handle);
    this.#watchers.clear();
    this.#filteredFiles.clear();
  }
}
