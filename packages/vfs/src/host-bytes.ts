/**
 * The realm's own digest and Blob read, taken at load. In the no-COI Worker the runtime wraps both
 * prototypes in place later (`installHostAsyncKeepalive`): a call through them is a program's pending
 * work and holds its event loop; rifty's never is. A realm that wraps before this loads gets the wrapper.
 */
const { apply } = Reflect;
const subtle = globalThis.crypto?.subtle;
const digest = subtle?.digest;
const arrayBuffer = globalThis.Blob?.prototype.arrayBuffer;

export function hostDigest(algorithm: string, bytes: BufferSource): Promise<ArrayBuffer> {
  return apply(digest, subtle, [algorithm, bytes]);
}

export async function blobBytes(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await (apply(arrayBuffer, blob, []) as Promise<ArrayBuffer>));
}
