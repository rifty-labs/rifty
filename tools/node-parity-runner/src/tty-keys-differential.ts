/**
 * Seeded cooked-terminal differential (ADR-0619): one generated key sequence,
 * written at once, against Node under a real PTY and rifty's discipline. The
 * transcript is every echo plus each read as hex. Keys rifty refuses (`^Z`,
 * `^\`, `^S`) stay out: compat gaps. INTR stays out: its flush races Node's
 * reads on Linux itself. So does erasing a line past n_tty's echo buffer.
 */
import type { ParityCase } from './types.ts';

/** mulberry32: a fixed seed gives the same sequence everywhere. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PRINTABLE = ['a', 'b', 'z', 'Q', '7', '_', ' ', '/', '-', '.', '\t'];
/** 2-, 3- and 4-byte UTF-8, including continuation bytes 0x80-0x9f. */
const MULTIBYTE = ['é', 'Ж', '€', 'Ā', '中', '😀'];
const CONTROLS = ['\x01', '\x07', '\x08', '\x1b', '\x11'];
const EDITS = ['\x7f', '\x7f', '\x17', '\x15', '\x12'];
const RELEASES = ['\r', '\n'];

/** One cooked session: edits, quoted keys, `^D` releases, long lines, then Enter and EOF. */
export function cookedKeySequence(seed: number, tokens: number, longLine: boolean): string {
  const next = prng(seed);
  const pick = (from: readonly string[]): string =>
    from[Math.floor(next() * from.length)] as string;
  let keys = '';
  let lastPrintable = false;
  for (let i = 0; i < tokens; i++) {
    const roll = next();
    let key: string;
    let printable = false;
    if (longLine && i === Math.floor(tokens / 2)) {
      // Past n_tty's 4096-byte buffer, then released: a bulk erase or reprint
      // of it overflows n_tty's echo buffer, which drops echo by timing.
      key = 'x'.repeat(4090 + Math.floor(next() * 12));
      for (let n = Math.floor(next() * 4); n > 0; n--)
        key += pick([...PRINTABLE, ...MULTIBYTE, '\x7f']);
      key += pick([...RELEASES, '\x04']);
    } else if (roll < 0.4) {
      key = pick(PRINTABLE);
      printable = true;
    } else if (roll < 0.55) {
      key = pick(MULTIBYTE);
      printable = true;
    } else if (roll < 0.7) key = pick(EDITS);
    else if (roll < 0.76) key = pick(CONTROLS);
    else if (roll < 0.82) {
      // LNEXT quotes the next key, whatever it is.
      key = `\x16${pick([...PRINTABLE, ...MULTIBYTE, ...CONTROLS, ...EDITS, ...RELEASES, '\x04', '\x16'])}`;
    } else if (roll < 0.9) key = pick(RELEASES);
    // `^D` right after an inserted key: a non-empty line, released without NL.
    else if (lastPrintable) key = '\x04';
    else {
      key = pick(PRINTABLE);
      printable = true;
    }
    keys += key;
    lastPrintable = printable;
  }
  return `${keys}\r\x04`;
}

/** The program: one step marker, every read as hex, the list at EOF. */
export function cookedDifferentialCase(seed: number, tokens: number, longLine = false): ParityCase {
  return {
    kind: 'tty-keys',
    ttyKeys: [cookedKeySequence(seed, tokens, longLine)],
    code: `
      const reads = [];
      process.stdin.on('data', (chunk) => reads.push(chunk.toString('hex')));
      process.stdin.on('end', () => console.log(JSON.stringify(reads)));
      process.stdout.write('__RIFTY_TTY_STEP__\\n');
    `,
  };
}
