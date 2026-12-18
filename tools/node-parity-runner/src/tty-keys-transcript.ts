/**
 * `kind: 'tty-keys'` step protocol, shared by both sides (`tty-keys.ts`). No rifty
 * imports: the Node side (`run-in-node.ts`) loads it in plain Node and in browser-unit
 * specs, which cannot transform rifty sources.
 */
export const TTY_STEP_MARKER = '__RIFTY_TTY_STEP__';

/** Markers (each written as `marker\n`) removed; the PTY's ONLCR (`\r\n` for `\n`) folded back. */
export function ttyKeysTranscript(raw: string): string {
  return raw.replace(/\r\n/gu, '\n').replaceAll(`${TTY_STEP_MARKER}\n`, '');
}

/** Writes key `i` after the program's `i+1`-th marker. */
export function ttyKeyDriver(
  keys: readonly string[],
  write: (key: string) => void,
): (output: string) => void {
  let seen = '';
  let sent = 0;
  return (output) => {
    seen += output;
    const markers = seen.split(TTY_STEP_MARKER).length - 1;
    while (sent < Math.min(markers, keys.length)) write(keys[sent++] as string);
  };
}
