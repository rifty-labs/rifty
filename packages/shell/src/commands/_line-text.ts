/**
 * A file's bytes as text and back without loss: a byte that is not UTF-8 is the lone surrogate
 * U+DC00 + byte (U+DC80…U+DCFF), which no valid text holds.
 */

const loose = new TextDecoder('utf-8', { ignoreBOM: true });
export const encoder = new TextEncoder();
const STRAY = /[\udc80-\udcff]/u;

export const hasStrayByte = (text: string): boolean => STRAY.test(text);

/** The length of the UTF-8 sequence at `at` (RFC 3629: no overlong, no surrogate), 0 = none. */
function sequence(b: Uint8Array, at: number): number {
  const lead = b[at]!;
  if (lead < 0x80) return 1;
  const length =
    lead >= 0xc2 && lead <= 0xdf ? 2 : lead >> 4 === 0xe ? 3 : lead >= 0xf0 && lead <= 0xf4 ? 4 : 0;
  if (length === 0 || at + length > b.length) return 0;
  for (let i = 1; i < length; i++) if (b[at + i]! >> 6 !== 2) return 0;
  const second = b[at + 1]!;
  if ((lead === 0xe0 && second < 0xa0) || (lead === 0xed && second > 0x9f)) return 0;
  if ((lead === 0xf0 && second < 0x90) || (lead === 0xf4 && second > 0x8f)) return 0;
  return length;
}

/** The text with U+FFFD for what is not UTF-8: whole texts are found in it, no line is printed from it. */
export const looseText = (bytes: Uint8Array): string => loose.decode(bytes);

/** The exact text; `known` is the loose one. */
export function decodeText(bytes: Uint8Array, known = looseText(bytes)): string {
  if (!known.includes('\ufffd')) return known;
  let text = '';
  let from = 0;
  for (let i = 0; i < bytes.length; ) {
    const length = sequence(bytes, i);
    if (length === 0) {
      if (from < i) text += looseText(bytes.subarray(from, i));
      text += String.fromCharCode(0xdc00 + bytes[i]!);
      from = i + 1;
    }
    i += length || 1;
  }
  return text + looseText(bytes.subarray(from));
}

/** The bytes `decodeText` read `text` from. */
export function encodeText(text: string): string | Uint8Array {
  const first = text.search(STRAY);
  if (first === -1) return text;
  // UTF-8 takes at most three bytes per UTF-16 code unit.
  const bytes = new Uint8Array(3 * text.length);
  let written = 0;
  let from = 0;
  const span = (end: number) => {
    if (from < end) {
      written += encoder.encodeInto(text.slice(from, end), bytes.subarray(written)).written;
    }
  };
  for (let i = first; i < text.length; ) {
    const point = text.codePointAt(i)!;
    if (point >= 0xdc80 && point <= 0xdcff) {
      span(i);
      bytes[written++] = point - 0xdc00;
      from = i + 1;
    }
    // A pair's second code unit can look like a stray byte.
    i += point > 0xffff ? 2 : 1;
  }
  span(text.length);
  return bytes.slice(0, written);
}
