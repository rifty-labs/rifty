/**
 * Typeahead: input typed during a run that no program read is the next prompt's, as bash's
 * readline reads a Linux PTY (readings terminal-tty/typeahead). The host hands it over at the run's
 * end; the editor takes it key by key before any later key; what follows a line it runs is that
 * run's input already typed.
 */

/** Passed with an interactive line to its host. */
export interface TerminalTypeahead {
  /** Typed before this run and not consumed by the prompt: the run's input (echoed already). */
  readonly ahead: Uint8Array;
  /** At the run's end: input no program read, the next prompt's keys. */
  hand(unread: Uint8Array): void;
}

const ESC = 0x1b;
const PASTE_START = Uint8Array.of(ESC, 0x5b, 0x32, 0x30, 0x30, 0x7e); // ESC[200~
const PASTE_END = Uint8Array.of(ESC, 0x5b, 0x32, 0x30, 0x31, 0x7e); // ESC[201~

function startsWith(bytes: Uint8Array, at: number, prefix: Uint8Array): boolean {
  return prefix.every((byte, i) => bytes[at + i] === byte);
}

function indexOf(bytes: Uint8Array, needle: Uint8Array, from: number): number {
  for (let at = from; at + needle.length <= bytes.length; at++) {
    if (startsWith(bytes, at, needle)) return at;
  }
  return -1;
}

function isText(code: number): boolean {
  return code > 0x20 && code !== 0x7f;
}

/**
 * The keys a terminal would deliver for `bytes`: an escape sequence whole (CSI, SS3, Meta+key), a
 * run of text (UTF-8 sequences whole), a space alone (rewrite rules act on a typed space), each
 * control byte, a bracketed paste whole (readline inserts it; its CR runs nothing). NUL (n_tty's
 * EOF mark; readline's C-@ changes nothing) and ETX (data when typed raw; readline ignores it)
 * stay single keys: the prompt skips them, a line's rest keeps them.
 */
export function typedKeys(bytes: Uint8Array): Uint8Array[] {
  const keys: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; ) {
    const code = bytes[at] as number;
    let end = at + 1;
    if (startsWith(bytes, at, PASTE_START)) {
      const close = indexOf(bytes, PASTE_END, at + PASTE_START.length);
      end = close < 0 ? bytes.length : close + PASTE_END.length;
    } else if (code === ESC && end < bytes.length) {
      const next = bytes[end++] as number;
      if (next === 0x5b) {
        while (end < bytes.length) {
          const byte = bytes[end++] as number;
          if (byte >= 0x40 && byte <= 0x7e) break;
        }
      } else if (next === 0x4f && end < bytes.length) end++;
      // Meta + a UTF-8 character: the whole character.
      else
        while (next >= 0xc0 && end < bytes.length && ((bytes[end] as number) & 0xc0) === 0x80)
          end++;
    } else if (isText(code)) {
      while (end < bytes.length && isText(bytes[end] as number)) end++;
    }
    keys.push(bytes.subarray(at, end));
    at = end;
  }
  return keys;
}

/** Keys handed over by a run's end, then live keys typed while the prompt takes them: bytes. */
export class TypeaheadQueue {
  #keys: Uint8Array[] = [];
  #next = 0;
  #feeding = false;
  readonly #decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  readonly #encoder = new TextEncoder();

  /** `take`: one key to the prompt; `ready`: the prompt reads (no run busy, not disposed). */
  constructor(
    private readonly take: (key: string) => Promise<void>,
    private readonly ready: () => boolean,
  ) {}

  /** A live key at the prompt: queued behind typeahead (true); a live `^C` flushes it (n_tty isig). */
  queueLive(data: string): boolean {
    if (!this.#feeding) return false;
    if (data === '\x03') this.#keys.length = this.#next = 0;
    else this.#keys.push(this.#encoder.encode(data));
    return data !== '\x03';
  }

  /** The rest not yet replayed, byte for byte: the input of the line the prompt runs. */
  takeRest(): Uint8Array {
    const rest = this.#keys.slice(this.#next);
    this.#keys = [];
    this.#next = 0;
    const bytes = new Uint8Array(rest.reduce((sum, key) => sum + key.length, 0));
    let offset = 0;
    for (const key of rest) {
      bytes.set(key, offset);
      offset += key.length;
    }
    return bytes;
  }

  /** The prompt takes handed input before later keys; an Enter in it runs that line. */
  async feed(unread: Uint8Array | undefined): Promise<void> {
    if (unread?.length) for (const key of typedKeys(unread)) this.#keys.push(key);
    if (this.#feeding) return;
    this.#feeding = true;
    try {
      while (this.#next < this.#keys.length && this.ready()) {
        const key = this.#keys[this.#next++] as Uint8Array;
        if (key.length === 1 && (key[0] === 0x00 || key[0] === 0x03)) continue; // no prompt keys
        const text = this.#decoder.decode(key);
        // A paste's CR (xterm's line end) is a line break in the editor, not Enter.
        await this.take(startsWith(key, 0, PASTE_START) ? text.replace(/\r\n?/g, '\n') : text);
      }
    } catch (error) {
      this.#keys.length = this.#next = 0; // the prompt stopped taking: no later line gets them
      throw error;
    } finally {
      this.#feeding = false;
      if (this.#next === this.#keys.length) this.#keys.length = this.#next = 0;
    }
  }
}
