/**
 * Seeded cooked-terminal differential (ADR-0619): one generated key sequence,
 * written at once, against Node under a real PTY and rifty's discipline. The
 * transcript is every echo plus each read as hex. Keys rifty refuses (`^Z`,
 * `^\`, `^S`) stay out: compat gaps. So does erasing a line past n_tty's echo
 * buffer. INTR comes only as the last key of a write with no released line
 * and no START (`^Q`): a released line races Node's reads, and START's
 * `process_echoes` races INTR's echo flush, on Linux itself.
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

/** Raw keys: every byte passes, `~` excepted (the program's phase sentinel). */
const RAW = [
  ...PRINTABLE,
  ...MULTIBYTE,
  ...CONTROLS,
  '\x03',
  '\x04',
  '\r',
  '\x7f',
  '\x16',
  '\x1a',
  '\x13',
];
/** Cooked keys that release nothing: a phase releases one line, its sentinel's. */
const HELD = [...PRINTABLE, ...MULTIBYTE, ...CONTROLS, ...EDITS];
const BEFORE_INTR = HELD.filter((key) => key !== '\x11');

/**
 * Phases alternating cooked/raw, one write each. A cooked phase is keys, `~`
 * and Enter (the program's cue to switch), then held keys left pending across
 * the switch, often ending in LNEXT. A raw phase ends in `~`. The last phase is
 * cooked: Enter and `^D`, or (with `interrupt`) held keys then INTR in that write.
 */
export function modeKeySequence(seed: number, phases: number, interrupt: boolean): string[] {
  const next = prng(seed);
  const pick = (from: readonly string[]): string =>
    from[Math.floor(next() * from.length)] as string;
  const held = (count: number, from: readonly string[] = HELD): string => {
    let keys = '';
    for (let i = 0; i < count; i++) {
      keys += next() < 0.15 ? `\x16${pick([...from, ...RELEASES, '\x04', '\x16'])}` : pick(from);
    }
    return keys;
  };
  const writes: string[] = [];
  for (let phase = 0; phase < phases; phase++) {
    const count = 1 + Math.floor(next() * 12);
    if (phase === phases - 1) {
      writes.push(interrupt ? `${held(count, BEFORE_INTR)}\x03` : `${held(count)}\r\x04`);
    } else if (phase % 2 === 1) {
      let keys = '';
      for (let i = 0; i < count; i++) keys += pick(RAW);
      writes.push(`${keys}~`);
    } else {
      writes.push(`${held(count)}~\r${held(Math.floor(next() * 4))}${next() < 0.4 ? '\x16' : ''}`);
    }
  }
  return writes;
}

/**
 * The program: each phase's reads joined; when `~` ends it, the mode flips, then they are printed. In
 * that order: the ioctl waits until n_tty has echoed the whole write, which the output would cut into.
 */
export function modeDifferentialCase(seed: number, phases: number, interrupt: boolean): ParityCase {
  return {
    kind: 'tty-keys',
    ttyKeys: modeKeySequence(seed, phases, interrupt),
    ...(interrupt ? { ttyInterrupt: true as const } : {}),
    code: `
      const say = (text) => process.stdout.write(text + '\\n');
      let raw = false;
      let phase = 0;
      let reads = '';
      process.stdin.on('data', (chunk) => {
        reads += chunk.toString('hex');
        if (!chunk.includes(0x7e) || phase === ${phases - 1}) return;
        const line = JSON.stringify([phase, raw, reads]);
        reads = '';
        phase++;
        raw = !raw;
        process.stdin.setRawMode(raw);
        say(line);
        say('__RIFTY_TTY_STEP__');
      });
      process.stdin.on('end', () => { if (reads) say(JSON.stringify([phase, raw, reads])); });
      say('__RIFTY_TTY_STEP__');
    `,
  };
}
