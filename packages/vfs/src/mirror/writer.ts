/**
 * Owner side of the shared index (ADR-0628, layout in `layout.ts`): the only writer. Changes a
 * reader can reach happen inside a section (`VER` odd); retiring entries no reader can reach (a
 * removed subtree below its unlinked top) happens outside. Blocks are power-of-two words, reused
 * per size; the buffer grows, never shrinks.
 */
import type { FsStat } from '../stat-metadata.ts';
import {
  CAP,
  ENTRY_WORDS,
  E_FIRST,
  E_HASH,
  E_KIND,
  E_NAME,
  E_NAME_LEN,
  E_NEXT,
  E_NUMS,
  E_PARENT,
  E_PREV,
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
  TOMB,
  VER,
  hashName,
  sameText,
  storeNumber,
  storeText,
  textWords,
} from './layout.ts';
import { StatShapes } from './template.ts';

const MIN_CAP = 1024;
/** Removed entries retired per slice off the call path. */
const RECLAIM_SLICE = 4096;

const sizeOf = (words: number) => {
  let size = 4;
  while (size < words) size *= 2;
  return size;
};

/** The buffer cannot grow (reservation spent or memory refused): the mirror goes off. */
export class MirrorFull extends Error {}

export class MirrorWriter {
  readonly buffer: GrowableSharedArrayBuffer;
  #view: Int32Array;
  #ver = 0;
  #inSection = false;
  #epoch = 0;
  #top = HEADER_WORDS;
  readonly #free = new Map<number, number[]>();
  #live = 0;
  #tombs = 0;
  readonly #shapes = new StatShapes();
  /** Tops of removed subtrees whose descendants still hold slots and blocks. */
  #pending: number[] = [];
  #reclaimQueued = false;

  /** Writes `buffer` from its next section on (one writer at a time: the last one uncovered). */
  constructor(buffer: GrowableSharedArrayBuffer) {
    this.buffer = buffer;
    this.#view = new Int32Array(this.buffer, 0, this.buffer.byteLength >> 2);
  }

  /** Changes when an entry may have left its path (remove, move, restart). */
  get epoch(): number {
    return this.#epoch;
  }

  get root(): number {
    return Atomics.load(this.#view, ROOT);
  }

  /** Open a section: readers that overlap it retry or ask the owner. Never nested (`VER` would read even). */
  begin(): void {
    if (this.#inSection) throw new Error('mirror section opened inside a section');
    // From the buffer's own count: a writer on a used buffer continues it, odd as long as it is open.
    const ver = Atomics.load(this.#view, VER);
    this.#ver = ver + (ver & 1 ? 2 : 1);
    Atomics.store(this.#view, VER, this.#ver);
    this.#inSection = true;
  }

  /** Close it: what it stored is one step for every reader. */
  commit(): void {
    this.#inSection = false;
    Atomics.store(this.#view, VER, ++this.#ver);
  }

  /** Inside a section. Off: nothing queued is retired (the next writer of this buffer reuses it). */
  setState(on: boolean): void {
    Atomics.store(this.#view, STATE, on ? 1 : 0);
    if (!on) this.#pending = [];
  }

  /**
   * With `STATE` 0 committed, outside a section: drop everything, start from `root` (a directory).
   * No reader reads the index while it is off, so every block is free again at once.
   */
  restart(root: string, stat: FsStat): void {
    this.#epoch++;
    Atomics.add(this.#view, GEN, 1);
    this.#top = HEADER_WORDS;
    this.#free.clear();
    this.#shapes.clear();
    this.#pending = [];
    this.#live = 0;
    this.#tombs = 0;
    const cap = MIN_CAP;
    const table = this.#alloc(cap * 2);
    for (let i = 0; i < cap * 2; i++) Atomics.store(this.#view, table + i, 0);
    Atomics.store(this.#view, TABLE, table);
    Atomics.store(this.#view, CAP, cap);
    const blob = this.#alloc(textWords(root.length));
    storeText(this.#view, blob, root);
    Atomics.store(this.#view, ROOT_PATH, blob);
    Atomics.store(this.#view, ROOT_PATH_LEN, root.length);
    const entry = this.#alloc(ENTRY_WORDS);
    this.#fill(entry, 0, KIND_DIR, 0, 0, 0);
    this.#setStat(entry, stat);
    Atomics.store(this.#view, ROOT, entry);
  }

  kind(entry: number): number {
    return Atomics.load(this.#view, entry + E_KIND);
  }

  parent(entry: number): number {
    return Atomics.load(this.#view, entry + E_PARENT);
  }

  /** The child `name` of directory `parent`, 0 when unpublished. */
  child(parent: number, name: string): number {
    const slot = this.#find(parent, name, hashName(parent, name, 0, name.length));
    return slot < 0 ? 0 : Atomics.load(this.#view, slot + 1);
  }

  /** Children of `dir`, as entries. */
  children(dir: number): number[] {
    const out: number[] = [];
    for (let at = Atomics.load(this.#view, dir + E_FIRST); at !== 0; ) {
      out.push(at);
      at = Atomics.load(this.#view, at + E_NEXT);
    }
    return out;
  }

  /** Inside a section: publish `name` under directory `parent`. */
  insert(parent: number, name: string, kind: number, stat: FsStat, target: string): number {
    const hash = hashName(parent, name, 0, name.length);
    const entry = this.#alloc(ENTRY_WORDS);
    const blob = this.#alloc(textWords(name.length));
    storeText(this.#view, blob, name);
    this.#fill(entry, parent, kind, blob, name.length, hash);
    this.#setStat(entry, stat);
    this.#setTarget(entry, target);
    this.#link(entry, parent);
    this.#place(hash, entry);
    this.#live++;
    return entry;
  }

  /** Inside a section: new `lstat` (and link target) for a published entry of the same kind. */
  update(entry: number, stat: FsStat, target: string): void {
    this.#setStat(entry, stat);
    this.#setTarget(entry, target);
  }

  /**
   * Inside a section: unpublish `entry` with its subtree. Only the top is unlinked here: below it
   * nothing is reachable any more; its slots and blocks are retired later ({@link reclaim}).
   */
  remove(entry: number): void {
    this.#epoch++;
    this.#unlink(entry);
    this.#unplace(entry);
    this.#pending.push(entry);
  }

  /** Inside a section: `entry` (subtree kept) becomes `name` under `parent`. */
  move(entry: number, parent: number, name: string): void {
    this.#epoch++;
    this.#unlink(entry);
    this.#unplace(entry);
    this.#live++;
    this.#release(
      Atomics.load(this.#view, entry + E_NAME),
      textWords(Atomics.load(this.#view, entry + E_NAME_LEN)),
    );
    const hash = hashName(parent, name, 0, name.length);
    const blob = this.#alloc(textWords(name.length));
    storeText(this.#view, blob, name);
    Atomics.store(this.#view, entry + E_PARENT, parent);
    Atomics.store(this.#view, entry + E_NAME, blob);
    Atomics.store(this.#view, entry + E_NAME_LEN, name.length);
    Atomics.store(this.#view, entry + E_HASH, hash);
    this.#link(entry, parent);
    this.#place(hash, entry);
  }

  /**
   * After a commit: removed subtrees are retired in slices off the call path (`schedule`), or one
   * slice now when an allocation would grow the buffer.
   */
  settle(schedule: (task: () => void) => void): void {
    if (this.#pending.length === 0 || this.#reclaimQueued) return;
    this.#reclaimQueued = true;
    schedule(() => {
      this.#reclaimQueued = false;
      this.reclaim(RECLAIM_SLICE);
      this.settle(schedule);
    });
  }

  /** Retire up to `budget` removed entries (all with `Infinity`); returns how many remain queued. */
  reclaim(budget: number): number {
    const view = this.#view;
    for (let left = budget; left > 0 && this.#pending.length > 0; left--) {
      const entry = this.#pending.at(-1) as number;
      // One child per step (unreachable, so its list is cut freely): a wide directory spans slices.
      const child = Atomics.load(view, entry + E_FIRST);
      if (child !== 0) {
        Atomics.store(view, entry + E_FIRST, Atomics.load(view, child + E_NEXT));
        this.#unplace(child);
        this.#pending.push(child);
        continue;
      }
      this.#pending.pop();
      const name = Atomics.load(view, entry + E_NAME_LEN);
      this.#release(Atomics.load(view, entry + E_NAME), textWords(name));
      const target = Atomics.load(view, entry + E_TARGET_LEN);
      this.#release(Atomics.load(view, entry + E_TARGET), textWords(target));
      this.#release(entry, ENTRY_WORDS);
    }
    return this.#pending.length;
  }

  /** Words in use, blocks free for reuse included (what the buffer must hold). */
  get usedBytes(): number {
    return this.#top * 4;
  }

  get liveEntries(): number {
    return this.#live;
  }

  #fill(entry: number, parent: number, kind: number, name: number, nameLen: number, hash: number) {
    const view = this.#view;
    Atomics.store(view, entry + E_KIND, kind);
    Atomics.store(view, entry + E_PARENT, parent);
    Atomics.store(view, entry + E_FIRST, 0);
    Atomics.store(view, entry + E_NEXT, 0);
    Atomics.store(view, entry + E_PREV, 0);
    Atomics.store(view, entry + E_NAME, name);
    Atomics.store(view, entry + E_NAME_LEN, nameLen);
    Atomics.store(view, entry + E_TARGET, 0);
    Atomics.store(view, entry + E_TARGET_LEN, 0);
    Atomics.store(view, entry + E_HASH, hash);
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

  #setTarget(entry: number, target: string): void {
    const view = this.#view;
    const old = Atomics.load(view, entry + E_TARGET);
    const oldLength = Atomics.load(view, entry + E_TARGET_LEN);
    if (
      oldLength === target.length &&
      (old === 0 || sameText(view, old, oldLength, target, 0, target.length))
    )
      return;
    this.#release(old, textWords(oldLength));
    let blob = 0;
    if (target.length > 0) {
      blob = this.#alloc(textWords(target.length));
      storeText(this.#view, blob, target);
    }
    // `#alloc` may have grown the buffer: a new view.
    Atomics.store(this.#view, entry + E_TARGET, blob);
    Atomics.store(this.#view, entry + E_TARGET_LEN, target.length);
  }

  #link(entry: number, parent: number): void {
    const view = this.#view;
    const first = Atomics.load(view, parent + E_FIRST);
    Atomics.store(view, entry + E_PREV, 0);
    Atomics.store(view, entry + E_NEXT, first);
    if (first !== 0) Atomics.store(view, first + E_PREV, entry);
    Atomics.store(view, parent + E_FIRST, entry);
  }

  #unlink(entry: number): void {
    const view = this.#view;
    const parent = Atomics.load(view, entry + E_PARENT);
    const prev = Atomics.load(view, entry + E_PREV);
    const next = Atomics.load(view, entry + E_NEXT);
    if (prev !== 0) Atomics.store(view, prev + E_NEXT, next);
    else if (parent !== 0) Atomics.store(view, parent + E_FIRST, next);
    if (next !== 0) Atomics.store(view, next + E_PREV, prev);
  }

  /** Slot (word offset) holding (`parent`, name) or -1. */
  #find(parent: number, name: string, hash: number): number {
    const view = this.#view;
    const table = Atomics.load(view, TABLE);
    const mask = Atomics.load(view, CAP) - 1;
    for (let i = hash & mask; ; i = (i + 1) & mask) {
      const slot = table + 2 * i;
      const entry = Atomics.load(view, slot + 1);
      if (entry === 0) return -1;
      if (
        entry !== TOMB &&
        Atomics.load(view, slot) === hash &&
        Atomics.load(view, entry + E_PARENT) === parent &&
        sameText(
          view,
          Atomics.load(view, entry + E_NAME),
          Atomics.load(view, entry + E_NAME_LEN),
          name,
          0,
          name.length,
        )
      )
        return slot;
    }
  }

  #place(hash: number, entry: number): void {
    // Load (tombs count) stays ≤ ½: every probe ends at an empty slot.
    if ((this.#live + this.#tombs + 1) * 2 > Atomics.load(this.#view, CAP)) this.#rehash();
    const view = this.#view;
    const table = Atomics.load(view, TABLE);
    const mask = Atomics.load(view, CAP) - 1;
    for (let i = hash & mask; ; i = (i + 1) & mask) {
      const slot = table + 2 * i;
      const held = Atomics.load(view, slot + 1);
      if (held !== 0 && held !== TOMB) continue;
      if (held === TOMB) this.#tombs--;
      Atomics.store(view, slot, hash);
      Atomics.store(view, slot + 1, entry);
      return;
    }
  }

  /** Tomb `entry`'s slot: a probe passes it as it passed the entry. */
  #unplace(entry: number): void {
    const view = this.#view;
    const table = Atomics.load(view, TABLE);
    const mask = Atomics.load(view, CAP) - 1;
    for (let i = Atomics.load(view, entry + E_HASH) & mask; ; i = (i + 1) & mask) {
      const held = Atomics.load(view, table + 2 * i + 1);
      if (held === 0) return;
      if (held !== entry) continue;
      Atomics.store(view, table + 2 * i + 1, TOMB);
      this.#tombs++;
      this.#live--;
      return;
    }
  }

  /**
   * A new table at 4 × live, built by the insert that would pass ½ load, inside its section (or
   * one of its own while the mirror is off); the old one is free at once (a reader still probing
   * it fails its version check).
   */
  #rehash(): void {
    const view = this.#view;
    const oldTable = Atomics.load(view, TABLE);
    const oldCap = Atomics.load(view, CAP);
    let cap = MIN_CAP;
    while (cap < (this.#live + 1) * 4) cap *= 2;
    const table = this.#alloc(cap * 2);
    const fresh = this.#view;
    for (let i = 0; i < cap * 2; i++) Atomics.store(fresh, table + i, 0);
    const mask = cap - 1;
    for (let i = 0; i < oldCap; i++) {
      const entry = Atomics.load(fresh, oldTable + 2 * i + 1);
      if (entry === 0 || entry === TOMB) continue;
      const hash = Atomics.load(fresh, oldTable + 2 * i);
      let j = hash & mask;
      while (Atomics.load(fresh, table + 2 * j + 1) !== 0) j = (j + 1) & mask;
      Atomics.store(fresh, table + 2 * j, hash);
      Atomics.store(fresh, table + 2 * j + 1, entry);
    }
    const inSection = this.#inSection;
    if (!inSection) this.begin();
    Atomics.store(fresh, TABLE, table);
    Atomics.store(fresh, CAP, cap);
    if (!inSection) this.commit();
    this.#tombs = 0;
    this.#release(oldTable, oldCap * 2);
  }

  #alloc(words: number): number {
    const size = sizeOf(words);
    const reused = this.#free.get(size)?.pop();
    if (reused !== undefined) return reused;
    if ((this.#top + size) * 4 > this.buffer.byteLength && this.#pending.length > 0) {
      // Retire removed entries before growing: a reinstall after `rm -rf` reuses their blocks.
      this.reclaim(RECLAIM_SLICE);
      const again = this.#free.get(size)?.pop();
      if (again !== undefined) return again;
    }
    const at = this.#top;
    this.#ensure(at + size);
    this.#top = at + size;
    return at;
  }

  /** Free a block of `words` (as allocated; 0 / no block: nothing). */
  #release(at: number, words: number): void {
    if (at === 0) return;
    const size = sizeOf(words);
    const list = this.#free.get(size);
    if (list) list.push(at);
    else this.#free.set(size, [at]);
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
