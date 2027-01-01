/**
 * Owner side of the shared index (ADR-0628, layout in `layout.ts`): the only writer. It builds the
 * index only while the mirror is off (`STATE` 0 and counted: no reader reads it), then turns it on;
 * an index once on is never changed, only dropped by the next restart. Blocks are bump-allocated;
 * the buffer grows, never shrinks.
 */
import type { FsStat } from '../stat-metadata.ts';
import {
  CAP,
  ENTRY_WORDS,
  E_DATA,
  E_DATA_LEN,
  E_FIRST,
  E_KIND,
  E_NAME,
  E_NAME_LEN,
  E_NEXT,
  E_NUMS,
  E_PARENT,
  E_TARGET,
  E_TARGET_LEN,
  E_TMPL,
  E_TMPL_LEN,
  GEN,
  type GrowableSharedArrayBuffer,
  HEADER_WORDS,
  KIND_DIR,
  MAX_NUMS,
  ROOT,
  ROOT_PATH,
  ROOT_PATH_LEN,
  STATE,
  TABLE,
  VER,
  hashName,
  storeNumber,
  storeText,
  textWords,
} from './layout.ts';
import { StatShapes } from './template.ts';

const MIN_CAP = 1024;

/** The buffer cannot grow (reservation spent or memory refused): the mirror goes off. */
class MirrorFull extends Error {}

export class MirrorWriter {
  readonly buffer: GrowableSharedArrayBuffer;
  #view: Int32Array;
  #top = HEADER_WORDS;
  #live = 0;
  readonly #shapes = new StatShapes();

  /** Writes `buffer` from its next restart on (one writer at a time: the last one uncovered). */
  constructor(buffer: GrowableSharedArrayBuffer) {
    this.buffer = buffer;
    this.#view = new Int32Array(this.buffer, 0, this.buffer.byteLength >> 2);
  }

  get root(): number {
    return Atomics.load(this.#view, ROOT);
  }

  /**
   * Turn the mirror on or off, then count the turn: a reader whose look spans it sees `VER` move
   * and retries or asks the owner. The buffer's own count: a writer on a used buffer continues it.
   */
  setState(on: boolean): void {
    Atomics.store(this.#view, STATE, on ? 1 : 0);
    Atomics.add(this.#view, VER, 1);
  }

  /**
   * With `STATE` 0 counted: drop everything, start from `root` (a directory) in a new generation
   * (readers' template caches are per generation).
   */
  restart(root: string, stat: FsStat): void {
    Atomics.add(this.#view, GEN, 1);
    this.#top = HEADER_WORDS;
    this.#shapes.clear();
    this.#live = 0;
    this.#table(MIN_CAP);
    const blob = this.#alloc(textWords(root.length));
    storeText(this.#view, blob, root);
    Atomics.store(this.#view, ROOT_PATH, blob);
    Atomics.store(this.#view, ROOT_PATH_LEN, root.length);
    const entry = this.#alloc(ENTRY_WORDS);
    this.#fill(entry, 0, KIND_DIR, 0, 0);
    this.#setStat(entry, stat);
    Atomics.store(this.#view, ROOT, entry);
  }

  /** With `STATE` 0 counted: publish `name` under directory `parent`. */
  insert(parent: number, name: string, kind: number, stat: FsStat, target: string): number {
    if ((this.#live + 1) * 2 > Atomics.load(this.#view, CAP)) this.#rehash();
    const entry = this.#alloc(ENTRY_WORDS);
    const blob = this.#alloc(textWords(name.length));
    storeText(this.#view, blob, name);
    this.#fill(entry, parent, kind, blob, name.length);
    this.#setStat(entry, stat);
    if (target.length > 0) {
      const at = this.#alloc(textWords(target.length));
      storeText(this.#view, at, target);
      Atomics.store(this.#view, entry + E_TARGET, at);
      Atomics.store(this.#view, entry + E_TARGET_LEN, target.length);
    }
    const view = this.#view;
    Atomics.store(view, entry + E_NEXT, Atomics.load(view, parent + E_FIRST));
    Atomics.store(view, parent + E_FIRST, entry);
    this.#place(hashName(parent, name, 0, name.length), entry);
    this.#live++;
    return entry;
  }

  /** With `STATE` 0 counted: the bytes of the file at `entry`. */
  setBytes(entry: number, bytes: Uint8Array): void {
    const at = this.#alloc((bytes.byteLength + 3) >> 2);
    new Uint8Array(this.buffer, at * 4, bytes.byteLength).set(bytes);
    Atomics.store(this.#view, entry + E_DATA, at);
    Atomics.store(this.#view, entry + E_DATA_LEN, bytes.byteLength);
  }

  /** Words in use (what the buffer must hold). */
  get usedBytes(): number {
    return this.#top * 4;
  }

  get liveEntries(): number {
    return this.#live;
  }

  #fill(entry: number, parent: number, kind: number, name: number, nameLen: number) {
    const view = this.#view;
    Atomics.store(view, entry + E_KIND, kind);
    Atomics.store(view, entry + E_PARENT, parent);
    Atomics.store(view, entry + E_FIRST, 0);
    Atomics.store(view, entry + E_NEXT, 0);
    Atomics.store(view, entry + E_NAME, name);
    Atomics.store(view, entry + E_NAME_LEN, nameLen);
    Atomics.store(view, entry + E_TARGET, 0);
    Atomics.store(view, entry + E_TARGET_LEN, 0);
  }

  /** `lstat` as the RPC encodes it: its shape's template (interned once) and its numbers. */
  #setStat(entry: number, stat: FsStat): void {
    const shape = this.#shapes.shape(stat);
    const numbers = this.#shapes.numbers;
    // No shape, or too many numbers: the entry is opaque, readers ask the owner for its stat.
    const fits = shape !== null && numbers.length <= MAX_NUMS;
    if (fits && shape.blob === 0) {
      shape.blob = this.#alloc(textWords(shape.template.length));
      storeText(this.#view, shape.blob, shape.template);
    }
    const view = this.#view;
    Atomics.store(view, entry + E_TMPL, fits ? shape.blob : 0);
    Atomics.store(view, entry + E_TMPL_LEN, fits ? shape.template.length : 0);
    if (!fits) return;
    for (let i = 0; i < numbers.length; i++) {
      storeNumber(view, entry + E_NUMS + 2 * i, numbers[i] as number);
    }
  }

  /** An empty table of `cap` slots. */
  #table(cap: number): void {
    const table = this.#alloc(cap * 2);
    for (let i = 0; i < cap * 2; i++) Atomics.store(this.#view, table + i, 0);
    Atomics.store(this.#view, TABLE, table);
    Atomics.store(this.#view, CAP, cap);
  }

  /** Load stays ≤ ½: every probe ends at an empty slot. */
  #place(hash: number, entry: number): void {
    const view = this.#view;
    const table = Atomics.load(view, TABLE);
    const mask = Atomics.load(view, CAP) - 1;
    let i = hash & mask;
    while (Atomics.load(view, table + 2 * i + 1) !== 0) i = (i + 1) & mask;
    Atomics.store(view, table + 2 * i, hash);
    Atomics.store(view, table + 2 * i + 1, entry);
  }

  /** A table at 4 × live, built by the insert that would pass ½ load; the old one is left behind. */
  #rehash(): void {
    const oldTable = Atomics.load(this.#view, TABLE);
    const oldCap = Atomics.load(this.#view, CAP);
    let cap = MIN_CAP;
    while (cap < (this.#live + 1) * 4) cap *= 2;
    this.#table(cap);
    for (let i = 0; i < oldCap; i++) {
      const entry = Atomics.load(this.#view, oldTable + 2 * i + 1);
      if (entry !== 0) this.#place(Atomics.load(this.#view, oldTable + 2 * i), entry);
    }
  }

  #alloc(words: number): number {
    const at = this.#top;
    this.#ensure(at + words);
    this.#top = at + words;
    return at;
  }

  #ensure(words: number): void {
    const need = words * 4;
    if (need <= this.#view.byteLength) return;
    // Another writer of this buffer may have grown it since this view was made.
    if (need > this.buffer.byteLength) {
      // Checked before growing: a grow the call cannot use would leave the view behind the buffer.
      if (need > this.buffer.maxByteLength) throw new MirrorFull('mirror reservation spent');
      try {
        this.buffer.grow(
          Math.min(Math.max(need, this.buffer.byteLength * 2), this.buffer.maxByteLength),
        );
      } catch (error) {
        throw new MirrorFull(String(error));
      }
    }
    // A fixed-length view: length-tracking ones are several times slower per access.
    this.#view = new Int32Array(this.buffer, 0, this.buffer.byteLength >> 2);
  }
}
