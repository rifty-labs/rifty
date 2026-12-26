/**
 * Async {@link Vfs} view over a {@link MemoryBackend}. By default each
 * `MemoryVfs` owns a fresh backend; pair it with a sibling `MemoryFsSync`
 * via {@link createMemoryFs} to share state across both surfaces (ADR-0014).
 *
 * Per the {@link Vfs} normalisation invariant, every public method normalises
 * its `path` argument before forwarding to the backend.
 *
 * The backend is held in a private slot — there is no public `.backend`
 * field. The only supported way to construct a paired async/sync VFS that
 * share storage is `createMemoryFs()`; reaching into the wrapper for the
 * backend is not a contract any consumer should depend on.
 */
import { assertReadWindow } from './errors.ts';
import { MemoryBackend } from './memory-backend.ts';
import { assertLinkTarget, normalizeAbsolute } from './path.ts';
import type { Vfs, VfsDirent, VfsStat } from './types.ts';
import { VFS_P, viewOf } from './vfs-nodes.ts';

const decoder = new TextDecoder('utf-8');

export class MemoryVfs implements Vfs {
  readonly #backend: MemoryBackend;

  constructor(backend?: MemoryBackend) {
    this.#backend = backend ?? new MemoryBackend();
  }

  async readFile(path: string): Promise<Uint8Array> {
    return this.#backend.readFile(normalizeAbsolute(path));
  }

  async readFileText(path: string, _encoding: 'utf8' = 'utf8'): Promise<string> {
    return decoder.decode(this.#backend.readFile(normalizeAbsolute(path)));
  }

  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    this.#backend.writeFile(normalizeAbsolute(path), data);
  }

  async readdir(path: string): Promise<readonly VfsDirent[]> {
    return this.#backend.readdirEntries(normalizeAbsolute(path));
  }

  async mkdir(path: string, options?: { recursive?: boolean }): Promise<void> {
    this.#backend.mkdir(normalizeAbsolute(path), options);
  }

  async rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void> {
    this.#backend.rm(normalizeAbsolute(path), options);
  }

  async symlink(target: string, path: string): Promise<void> {
    assertLinkTarget(target, path);
    this.#backend.symlink(target, normalizeAbsolute(path));
  }

  async readlink(path: string): Promise<string> {
    return this.#backend.readlink(normalizeAbsolute(path));
  }

  async stat(path: string): Promise<VfsStat> {
    return this.#backend.stat(normalizeAbsolute(path));
  }

  async exists(path: string): Promise<boolean> {
    return this.#backend.exists(normalizeAbsolute(path));
  }

  async utimes(path: string, atimeMs: number, mtimeMs: number): Promise<void> {
    this.#backend.utimes(normalizeAbsolute(path), atimeMs, mtimeMs);
  }

  async chmod(path: string, mode: number): Promise<void> {
    this.#backend.chmod(normalizeAbsolute(path), mode);
  }

  async openReadable(
    path: string,
    opts?: { chunkSize?: number; start?: number; end?: number },
  ): Promise<ReadableStream<Uint8Array>> {
    assertReadWindow(opts);
    const data = this.#backend.readFile(normalizeAbsolute(path));
    const total = VFS_P.taByteLength(data);
    const start = opts?.start ?? 0;
    const end = VFS_P.MathMin(opts?.end ?? total, total);
    const chunkSize = opts?.chunkSize ?? 64 * 1024;
    let offset = start;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= end) {
          controller.close();
          return;
        }
        const next = VFS_P.MathMin(offset + chunkSize, end);
        const len = next - offset;
        const chunk = new VFS_P.Uint8Array(len);
        if (len > 0) VFS_P.u8Set(chunk, viewOf(data, offset, len));
        controller.enqueue(chunk);
        offset = next;
      },
    });
  }
}
