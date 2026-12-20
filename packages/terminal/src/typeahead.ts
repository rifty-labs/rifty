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
