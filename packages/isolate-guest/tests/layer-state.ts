/** Layered states written by hand (ADR-0572 §5): what a guest could author, no writer in between. */
export const T0 = 1_600_000_000_000;
export const TIMES = { mtimeMs: T0, atimeMs: T0, ctimeMs: T0, birthtimeMs: T0 };

/** Raw rows: [kind 1 directory | 2 file, path, origin]. */
export function rawRows(rows: Iterable<readonly [number, string, string]>): Uint8Array {
  const out: number[] = [];
  const u32 = (n: number) => out.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24);
  const f = new DataView(new ArrayBuffer(32));
  for (let k = 0; k < 4; k++) f.setFloat64(8 * k, T0, true);
  const times = new Uint8Array(f.buffer);
  for (const [kind, path, origin] of rows) {
    out.push(kind);
    for (const t of [path, origin]) {
      u32(t.length);
      for (let i = 0; i < t.length; i++) out.push(t.charCodeAt(i) & 255, t.charCodeAt(i) >>> 8);
    }
    for (const b of times) out.push(b);
  }
  return Uint8Array.from(out);
}
/** `state` (magic and version kept) with this blob and these raw rows for its own. */
export function withRaw(
  state: Uint8Array,
  blob: Uint8Array,
  count: number,
  rows: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(16 + blob.byteLength + 4 + rows.byteLength);
  const view = new DataView(out.buffer);
  out.set(state.subarray(0, 12));
  view.setUint32(12, blob.byteLength, true);
  out.set(blob, 16);
  view.setUint32(16 + blob.byteLength, count, true);
  out.set(rows, 20 + blob.byteLength);
  return out;
}
/** The blob of explicit nodes in a state. */
export const blobOf = (state: Uint8Array): Uint8Array =>
  state.subarray(16, 16 + new DataView(state.buffer, state.byteOffset).getUint32(12, true));
