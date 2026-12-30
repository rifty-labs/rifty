/**
 * Line ends between a file and its blob, decided once per path from `core.autocrlf`, `core.eol` and
 * the attributes `text`, `eol` and the older `crlf` (`git help gitattributes`), as git 2.53 converts
 * where it reads a file, and in the files `stash` writes (`shell/tests/git-line-ends.test.ts`).
 * Not here: `filter`, `ident`, `working-tree-encoding`, `core.safecrlf` and its warnings.
 */
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { Attributes } from './attributes.ts';
import { configBoolean } from './config-text.ts';
import { isGitNotFound } from './errors.ts';
import { type OperationFs, absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { getSetting, getSwitch, gitdirOf } from './repo-config.ts';

/** `auto`: only a file that looks like text, as git guesses; `crlf`: CRLF in the file, LF in the blob. */
type Conversion = { readonly auto: boolean; readonly crlf: boolean } | undefined;

const CR = 13;
const LF = 10;

/** git's guess: binary has a NUL, a CR alone, or more than one control byte for each 128 others. */
function looksBinary(bytes: Uint8Array): boolean {
  let [printable, control] = [0, 0];
  for (let at = 0; at < bytes.length; at++) {
    const byte = bytes[at] as number;
    if (byte === 0 || (byte === CR && bytes[at + 1] !== LF)) return true;
    if (byte === CR || byte === LF) continue;
    // Backspace, tab, escape, form feed count as text; a closing Ctrl-Z as nothing.
    if (byte >= 32 ? byte !== 127 : [8, 9, 12, 27].includes(byte)) printable++;
    else if (!(byte === 26 && at === bytes.length - 1)) control++;
  }
  return printable >> 7 < control;
}

const hasCrlf = (bytes: Uint8Array) => {
  for (let at = bytes.indexOf(CR); at >= 0; at = bytes.indexOf(CR, at + 1))
    if (bytes[at + 1] === LF) return true;
  return false;
};
const alike = (one: Uint8Array, two: Uint8Array) =>
  one.length === two.length && one.every((byte, at) => byte === two[at]);

/** What the index holds for a path once the operation's writes are in: undefined, as now; null: none. */
export type Pending = (path: string) => Uint8Array | null | undefined;

/** What the index holds for a path, ours in a conflict; undefined for none. Read when first asked. */
function indexOf(fs: GitFs, dir: string, gitdir: string) {
  const cache = {};
  // isomorphic-git reads a file with its lock on the index held. It locks by name: `/.` is free, and
  // the reads go to the one name a hook's index stands in for. `async`: called with no path, they
  // must reject.
  const free: GitFs = {
    promises: {
      ...fs.promises,
      lstat: async (path) => fs.promises.lstat(normalizePath(path)),
      readFile: async (path, options) => fs.promises.readFile(normalizePath(path), options),
    },
  };
  let entries: Promise<Map<string, { oid: string; size: number }>> | undefined;
  const read = () =>
    GitIndexManager.acquire(
      { fs: new FileSystem(free), gitdir: `${gitdir}/.`, cache, allowUnmerged: true },
      async (index) =>
        new Map(index.entries.map((entry) => [entry.path, entry.stages[2] ?? entry])),
    );
  const entry = async (path: string) => {
    entries ??= read();
    return (await entries).get(path);
  };
  const blob = async (path: string): Promise<Uint8Array | undefined> => {
    const oid = (await entry(path))?.oid;
    if (!oid) return undefined;
    // git goes on without a lost object, too.
    const found = await git.readBlob({ fs, dir, gitdir, cache, oid }).catch((error: unknown) => {
      if (!isGitNotFound(error)) throw error;
    });
    return found?.blob;
  };
  return { entry, blob };
}

/** The file git writes for a blob. */
function written(conversion: Conversion, blob: Uint8Array): Uint8Array {
  if (!conversion?.crlf) return blob;
  if (conversion.auto && (blob.includes(CR) || looksBinary(blob))) return blob;
  const lone = blob.reduce(
    (count, byte, at) => count + Number(byte === LF && blob[at - 1] !== CR),
    0,
  );
  if (!lone) return blob;
  const out = new Uint8Array(blob.length + lone);
  let to = 0;
  blob.forEach((byte, at) => {
    if (byte === LF && blob[at - 1] !== CR) out[to++] = CR;
    out[to++] = byte;
  });
  return out;
}

const isWritten = (conversion: Conversion, blob: Uint8Array, bytes: Uint8Array) =>
  alike(blob, bytes) || alike(written(conversion, blob), bytes);

export class LineEnds {
  readonly gitdir: string;
  readonly #autocrlf: boolean | 'input';
  readonly #crlfText: boolean;
  readonly #index: ReturnType<typeof indexOf>;
  /** `.gitattributes` of the file first; of the index for a written file, as git takes them. */
  readonly #reading: Attributes;
  readonly #writing: Attributes;

  private constructor(
    fs: GitFs,
    dir: string,
    gitdir: string,
    settings: { autocrlf: boolean | 'input'; eol?: string | undefined },
    pending: Pending,
  ) {
    this.gitdir = gitdir;
    this.#autocrlf = settings.autocrlf;
    this.#crlfText =
      settings.autocrlf === 'input'
        ? false
        : settings.autocrlf || /^crlf$/i.test(settings.eol ?? '');
    this.#index = indexOf(fs, dir, gitdir);
    const { blob: index } = this.#index;
    const file = async (path: string) => {
      const at = joinPath(dir, path);
      const stat = await fs.promises.lstat(at).catch(absentOnProbe);
      if (!stat || !stat.isFile()) return undefined;
      return (await fs.promises.readFile(at)) as Uint8Array;
    };
    this.#reading = new Attributes(
      fs,
      gitdir,
      async (path) => (await file(path)) ?? (await index(path)),
    );
    this.#writing = new Attributes(fs, gitdir, async (path) => {
      const soon = pending(path);
      // Still on the disk, a file that is to go decides nothing.
      return soon === undefined ? ((await index(path)) ?? file(path)) : (soon ?? undefined);
    });
  }

  /** `fs` reads the files and `.git/config` as they are. */
  static async open(fs: GitFs, dir: string, pending: Pending = () => undefined): Promise<LineEnds> {
    const value = await getSwitch(fs, dir, 'core.autocrlf');
    // git refuses another word; here it is off (backlog `shell/git-config-isomorphic-readers`).
    const autocrlf =
      value === undefined || configBoolean(value) === undefined
        ? /^input$/i.test(value ?? '') && 'input'
        : configBoolean(value) === true;
    const eol = await getSetting(fs, dir, 'core.eol');
    return new LineEnds(fs, dir, await gitdirOf(fs, dir), { autocrlf, eol }, pending);
  }

  async #conversion(attributes: Attributes, path: string): Promise<Conversion> {
    const found = await attributes.of(path);
    const kind = (name: string) => {
      const value = found.get(name);
      if (value === true || value === false) return value;
      return value === 'auto' || value === 'input' ? value : undefined;
    };
    const text = kind('text') ?? kind('crlf');
    if (text === false) return undefined;
    const eol = found.get('eol');
    if (eol === 'lf' || eol === 'crlf') return { auto: text === 'auto', crlf: eol === 'crlf' };
    if (text === 'input') return { auto: false, crlf: false };
    if (text === undefined && this.#autocrlf === false) return undefined;
    return { auto: text !== true, crlf: this.#crlfText };
  }

  /** The blob git makes of the file `path` (from the top) with these bytes. */
  async toGit(path: string, bytes: Uint8Array): Promise<Uint8Array> {
    if (!hasCrlf(bytes)) return bytes;
    const conversion = await this.#conversion(this.#reading, path);
    if (!conversion || (conversion.auto && looksBinary(bytes))) return bytes;
    const held = await this.#index.blob(path);
    // git sees by its stat that a file is the one it wrote for this blob, and does not convert it
    // back: a blob with CRLF under `text` would come back another.
    if (held && isWritten(conversion, held, bytes)) return held;
    // A CRLF text already in the index stays one: else it would look changed for good.
    if (conversion.auto && held && hasCrlf(held) && !looksBinary(held)) return bytes;
    return bytes.filter((byte, at) => byte !== CR || bytes[at + 1] !== LF);
  }

  /**
   * The same, to tell whether the file is changed. As in git, one of another size than the index
   * remembers is, if in line ends alone: `status` shows it, and nothing overwrites it. The size 0
   * remembers nothing: the content decides.
   */
  async toCompare(path: string, bytes: Uint8Array): Promise<Uint8Array> {
    const entry = await this.#index.entry(path);
    if (!entry || (entry.size && entry.size !== bytes.length)) return bytes;
    return this.toGit(path, bytes);
  }

  /** The bytes git writes for the blob of `path`. */
  async toWorktree(path: string, blob: Uint8Array): Promise<Uint8Array> {
    return written(await this.#conversion(this.#writing, path), blob);
  }
}

/** One operation over the files of `dir`, each read as `how` says. */
export function readsAsGit(
  disk: OperationFs,
  dir: string,
  how: 'toGit' | 'toCompare',
): OperationFs {
  const root = `${normalizePath(dir)}/`.replace(/\/+$/, '/');
  let ends: Promise<LineEnds> | undefined;
  const written = new Set<string>();
  const over = (fs: GitFs): GitFs => ({
    ...fs,
    promises: {
      ...fs.promises,
      async writeFile(path, data, options) {
        await fs.promises.writeFile(path, data, options);
        const at = normalizePath(path);
        // It is as it was written: read back for its stat, it is no edit to convert.
        written.add(at);
        if (at.endsWith('/index')) ends = undefined;
      },
      async readFile(path, options) {
        const data = await fs.promises.readFile(path, options);
        const at = typeof data === 'string' || !data ? '' : normalizePath(path);
        if (!at.startsWith(root) || at.startsWith(`${root}.git/`) || written.has(at)) return data;
        const bytes = data as Uint8Array;
        if (!hasCrlf(bytes)) return bytes;
        ends ??= LineEnds.open(disk.fs, dir);
        const own = await ends;
        if (at.startsWith(`${normalizePath(own.gitdir)}/`)) return bytes;
        return own[how](at.slice(root.length), bytes);
      },
    },
  });
  return { fs: over(disk.fs), statusFs: () => over(disk.statusFs()) };
}
