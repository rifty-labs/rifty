/**
 * Line ends between a file and its blob, decided once per path from `core.autocrlf`, `core.eol` and
 * the attributes `text`, `eol` and the older `crlf` (`git help gitattributes`), as git 2.53 converts
 * in `add`, in `stash push` and in the files `stash` writes (`shell/tests/git-line-ends.test.ts`).
 * Not here: `filter`, `ident`, `working-tree-encoding`, `core.safecrlf` and its warnings.
 */
import { joinPath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { Attributes } from './attributes.ts';
import { configBoolean } from './config-text.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { getSetting, getSwitch } from './repo-config.ts';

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

const hasCrlf = (bytes: Uint8Array) =>
  bytes.some((byte, at) => byte === CR && bytes[at + 1] === LF);

/** The blob the index holds for a path, ours in a conflict; null for none. */
type IndexBlob = (path: string) => Promise<Uint8Array | null>;
/** What the index holds for a path once the operation's writes are in: undefined, as now; null: none. */
export type Pending = (path: string) => Uint8Array | null | undefined;

/** The object of each index entry, ours in a conflict. */
export async function indexOids(fs: GitFs, gitdir: string): Promise<Map<string, string>> {
  const oids = new Map<string, string>();
  await GitIndexManager.acquire(
    { fs: new FileSystem(fs), gitdir, cache: {}, allowUnmerged: true },
    async (index) => {
      for (const entry of index.entries) oids.set(entry.path, (entry.stages[2] ?? entry).oid);
    },
  );
  return oids;
}

function indexBlobs(
  fs: GitFs,
  dir: string,
  gitdir: string,
  oids: ReadonlyMap<string, string>,
): IndexBlob {
  return async (path) => {
    const oid = oids.get(path);
    return oid ? (await git.readBlob({ fs, dir, gitdir, oid })).blob : null;
  };
}

export class LineEnds {
  readonly #autocrlf: boolean | 'input';
  readonly #crlfText: boolean;
  readonly #index: IndexBlob;
  /** `.gitattributes` of the file first; of the index for a written file, as git takes them. */
  readonly #reading: Attributes;
  readonly #writing: Attributes;

  private constructor(
    fs: GitFs,
    dir: string,
    gitdir: string,
    settings: { autocrlf: boolean | 'input'; eol?: string | undefined },
    index: IndexBlob,
    pending: Pending,
  ) {
    this.#autocrlf = settings.autocrlf;
    this.#crlfText =
      settings.autocrlf === 'input'
        ? false
        : settings.autocrlf || /^crlf$/i.test(settings.eol ?? '');
    this.#index = index;
    const file = async (path: string) => {
      const at = joinPath(dir, path);
      const stat = await fs.promises.lstat(at).catch(absentOnProbe);
      if (!stat || !stat.isFile()) return undefined;
      return (await fs.promises.readFile(at)) as Uint8Array;
    };
    const indexed = async (path: string) => {
      const now = pending(path);
      return (now === undefined ? await index(path) : now) ?? undefined;
    };
    this.#reading = new Attributes(
      fs,
      gitdir,
      async (path) => (await file(path)) ?? (await index(path)) ?? undefined,
    );
    this.#writing = new Attributes(
      fs,
      gitdir,
      async (path) => (await indexed(path)) ?? (await file(path)),
    );
  }

  /** `fs` reads the files and `.git/config` as they are; `oids`: {@link indexOids}, read already. */
  static async open(
    fs: GitFs,
    dir: string,
    gitdir: string,
    {
      pending = () => undefined,
      oids,
    }: { pending?: Pending; oids?: ReadonlyMap<string, string> } = {},
  ): Promise<LineEnds> {
    const value = await getSwitch(fs, dir, 'core.autocrlf');
    // git refuses another word; here it is off (backlog `shell/git-config-isomorphic-readers`).
    const autocrlf =
      value === undefined || configBoolean(value) === undefined
        ? /^input$/i.test(value ?? '') && 'input'
        : configBoolean(value) === true;
    const eol = await getSetting(fs, dir, 'core.eol');
    return new LineEnds(
      fs,
      dir,
      gitdir,
      { autocrlf, eol },
      indexBlobs(fs, dir, gitdir, oids ?? (await indexOids(fs, gitdir))),
      pending,
    );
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
    const conversion = await this.#conversion(this.#reading, path);
    if (!conversion || !hasCrlf(bytes)) return bytes;
    if (conversion.auto) {
      if (looksBinary(bytes)) return bytes;
      // A CRLF text already in the index stays one: else it would look changed for good.
      const indexed = await this.#index(path);
      if (indexed && !looksBinary(indexed) && hasCrlf(indexed)) return bytes;
    }
    return bytes.filter((byte, at) => byte !== CR || bytes[at + 1] !== LF);
  }

  /** The bytes git writes for the blob of `path`. */
  async toWorktree(path: string, blob: Uint8Array): Promise<Uint8Array> {
    const conversion = await this.#conversion(this.#writing, path);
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
}
