/**
 * Typeahead (ADR-0619): input typed during a run that no program read is the next prompt's, as
 * bash's readline reads a Linux PTY. The host hands it over at the run's end; the editor takes it
 * key by key before any later key; what follows a line it runs is that run's input already typed.
 */

/** Passed with an interactive line to its host. */
export interface TerminalTypeahead {
  /** Typed before this run and not consumed by the prompt: the run's input (echoed already). */
  readonly ahead: Uint8Array;
  /** At the run's end: input no program read, the next prompt's keys. */
  hand(unread: Uint8Array): void;
}

const ESC = 0x1b;

function isText(code: number): boolean {
  return code > 0x20 && code !== 0x7f;
}

/**
 * The keys a terminal would deliver for `text`: an escape sequence whole (CSI, SS3, Meta+key), a
 * run of text, a space alone (rewrite rules act on a typed space), each control byte. NUL (n_tty's
 * EOF mark; readline's C-@ changes nothing) and ETX (data when typed raw; readline ignores it)
 * stay single keys: the prompt skips them, the rest after a line it runs keeps them as bytes.
 */
export function typedKeys(text: string): string[] {
  const keys: string[] = [];
  for (let at = 0; at < text.length; ) {
    const code = text.charCodeAt(at);
    let end = at + 1;
    if (code === ESC && end < text.length) {
      const next = text.charCodeAt(end++);
      if (next === 0x5b) {
        while (end < text.length) {
          const byte = text.charCodeAt(end++);
          if (byte >= 0x40 && byte <= 0x7e) break;
        }
      } else if (next === 0x4f && end < text.length) end++;
    } else if (isText(code)) {
      while (end < text.length && isText(text.charCodeAt(end))) end++;
    }
    keys.push(text.slice(at, end));
    at = end;
  }
  return keys;
}

/** Keys handed over by a run's end, then live keys typed while the prompt takes them. */
export class TypeaheadQueue {
  readonly #keys: string[] = [];
  #feeding = false;

  /** `take`: one key to the prompt; `ready`: the prompt reads (no run busy, not disposed). */
  constructor(
    private readonly take: (key: string) => Promise<void>,
    private readonly ready: () => boolean,
  ) {}

  /** A live key at the prompt: queued behind typeahead (true); a live `^C` flushes it (n_tty isig). */
  queueLive(data: string): boolean {
    if (!this.#feeding) return false;
    if (data === '\x03') this.#keys.length = 0;
    else this.#keys.push(data);
    return data !== '\x03';
  }

  /** The rest not yet replayed, byte for byte: the input of the line the prompt runs. */
  takeRest(): Uint8Array {
    return new TextEncoder().encode(this.#keys.splice(0).join(''));
  }

  /** The prompt takes handed input before later keys; an Enter in it runs that line. */
  async feed(unread: Uint8Array | undefined): Promise<void> {
    if (unread?.length) {
      for (const key of typedKeys(new TextDecoder().decode(unread))) this.#keys.push(key);
    }
    if (this.#feeding) return;
    this.#feeding = true;
    try {
      while (this.#keys.length > 0 && this.ready()) {
        const key = this.#keys.shift() as string;
        if (key !== '\0' && key !== '\x03') await this.take(key); // no keys to the prompt
      }
    } finally {
      this.#feeding = false;
    }
  }
}
