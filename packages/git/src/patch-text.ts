import { Buffer, bytesToString } from '@riftydev/io';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

// Keep the ordinary UTF-8 path. A malformed run between ASCII bytes gets one
// unpaired low surrogate per byte. Line and patch delimiters are always ASCII.
export function patchText(bytes: Uint8Array) {
  try {
    return utf8.decode(bytes);
  } catch {
    return bytesToString(bytes, 'latin1').replace(/[\x80-\xff]+/g, (run) => {
      try {
        return utf8.decode(Buffer.from(run, 'latin1'));
      } catch {
        return run.replace(/./g, (ch) => String.fromCharCode(0xdc00 + ch.charCodeAt(0)));
      }
    });
  }
}

export function patchBytes(text: string): Uint8Array {
  // /u skips the low half of a valid surrogate pair.
  if (!/[\udc80-\udcff]/u.test(text)) return encoder.encode(text);
  return Buffer.concat(
    text
      .split(/([\udc80-\udcff]+)/u)
      .map((part, i) => Buffer.from(part, i % 2 ? 'latin1' : 'utf8')),
  );
}
