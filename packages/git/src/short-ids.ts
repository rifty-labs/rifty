/** How many digits git shows of an object's name. */
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { getSetting, gitdirOf } from './repo-config.ts';

/** The name in as many digits as asked for, by default the repository's own number, or more until no other object has it. */
export type ShortId = (oid: string, digits?: number) => string;

const LONGEST = 40;
const SHORTEST = 4;

/** What `core.abbrev` asks for; nothing where the number of objects decides. */
export function abbrevOf(value: string | undefined): number | undefined {
  if (value === undefined || value.toLowerCase() === 'auto') return undefined;
  if (/^(no|off|false|)$/i.test(value)) return LONGEST;
  const [, sign, number, unit] =
    /^\s*([-+]?)(0[0-7]*|0x[\da-f]+|[1-9]\d*)([kmg]?)$/i.exec(value) ?? [];
  if (number === undefined)
    throw new Error(
      `bad numeric config value '${value}' for 'core.abbrev' in file .git/config: invalid unit`,
    );
  const n = /^0[0-7]/.test(number) ? Number.parseInt(number, 8) : Number(number);
  const digits = (sign === '-' ? -n : n) * 1024 ** ' kmg'.indexOf(unit?.toLowerCase() || ' ');
  if (digits < SHORTEST) throw new Error(`abbrev length out of range: ${digits}`);
  return Math.min(LONGEST, digits);
}

/** The names in a pack index (gitformat-pack, version 2), sorted: 20 bytes each, after how many begin with each byte or a lower one. */
class PackIndex {
  readonly #bytes: Uint8Array;
  readonly #view: DataView;
  constructor(bytes: Uint8Array, path: string) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const { byteLength } = bytes;
    const whole = byteLength > PackIndex.#NAMES && byteLength > PackIndex.#NAMES + this.size * 20;
    // Version 1 has no such beginning.
    if (!whole || this.#view.getUint32(0) !== 0xff744f63 || this.#view.getUint32(4) !== 2)
      throw new NotImplementedError('git.pack-index', `${path} is not a pack index of version 2`);
  }
  static readonly #COUNTS = 8;
  static readonly #NAMES = 8 + 256 * 4;

  get size(): number {
    return this.#upTo(255);
  }
  #upTo(byte: number): number {
    return byte < 0 ? 0 : this.#view.getUint32(PackIndex.#COUNTS + byte * 4);
  }
  #name(at: number): string {
    const start = PackIndex.#NAMES + at * 20;
    let name = '';
    for (const byte of this.#bytes.subarray(start, start + 20))
      name += byte.toString(16).padStart(2, '0');
    return name;
  }
  /** The names on both sides of `oid`: no other has more of its digits. */
  around(oid: string): string[] {
    const first = Number.parseInt(oid.slice(0, 2), 16);
    let [low, high] = [this.#upTo(first - 1), this.#upTo(first)];
    const [start, end] = [low, high];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.#name(middle) < oid) low = middle + 1;
      else high = middle;
    }
    const names: string[] = [];
    if (low > start) names.push(this.#name(low - 1));
    for (let at = low; at < Math.min(end, low + 2); at++) names.push(this.#name(at));
    return names;
  }
}

const shared = (a: string, b: string): number => {
  let digits = 0;
  while (digits < a.length && a[digits] === b[digits]) digits++;
  return digits;
};

export async function shortIds({ fs, dir }: { fs: GitFs; dir: string }): Promise<ShortId> {
  const objects = joinPath(await gitdirOf(fs, dir), 'objects');
  const list = async (path: string): Promise<string[]> =>
    (await fs.promises.readdir(path).catch(absentOnProbe)) || [];
  const wanted = abbrevOf(await getSetting(fs, dir, 'core.abbrev'));
  const packs: PackIndex[] = [];
  const files = new Set(await list(joinPath(objects, 'pack')));
  for (const name of files) {
    if (!name.endsWith('.idx') || !files.has(name.replace(/idx$/, 'pack'))) continue;
    const path = joinPath(objects, 'pack', name);
    packs.push(new PackIndex((await fs.promises.readFile(path)) as Uint8Array, path));
  }
  const loose = new Map<string, string[]>();
  for (const under of await list(objects))
    if (/^[0-9a-f]{2}$/.test(under)) {
      const names = await list(joinPath(objects, under));
      loose.set(
        under,
        names.filter((name) => /^[0-9a-f]{38}$/.test(name)),
      );
    }
  // Read off git: 8 digits from 4 ** 7 packed objects on, 9 from 4 ** 8; loose ones do not count.
  const packed = packs.reduce((sum, { size }) => sum + size, 0);
  let own = 7;
  while (4 ** own <= packed) own++;
  return (oid, digits = wanted ?? own) => {
    const near = packs.flatMap((pack) => pack.around(oid));
    for (const rest of loose.get(oid.slice(0, 2)) ?? []) near.push(oid.slice(0, 2) + rest);
    const others = near.filter((other) => other !== oid);
    return oid.slice(0, Math.max(digits, ...others.map((other) => shared(oid, other) + 1)));
  };
}
