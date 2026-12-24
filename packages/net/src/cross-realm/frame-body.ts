import { NotImplementedError } from '@riftydev/io';

export const STREAM_DRAIN_TIMEOUT = Symbol('preview-port-stream-drain-timeout');

/** A request's body in a `request` frame. */
export type PreviewRequestBody = Uint8Array | readonly Uint8Array[] | null;

function bodyChunks(body: Exclude<PreviewRequestBody, null>): readonly Uint8Array[] {
  return body instanceof Uint8Array ? [body] : body;
}

function cloneChunk(chunk: Uint8Array): Uint8Array {
  const copy = new Uint8Array(chunk.byteLength);
  copy.set(chunk);
  return copy;
}

export function bodyStreamFromChunks(
  body: Exclude<PreviewRequestBody, null>,
): ReadableStream<Uint8Array> {
  const chunks = bodyChunks(body).map(cloneChunk);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

export async function drainBodyWithDeadline(
  body: ReadableStream<Uint8Array>,
  timeoutMs: number,
): Promise<Uint8Array> {
  const reader = body.getReader();
  const deadline = createDrainDeadline(timeoutMs);
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const read = await Promise.race([reader.read(), deadline.promise]);
      if (read === STREAM_DRAIN_TIMEOUT) {
        const ceiling = unboundedBodyError(timeoutMs);
        await reader.cancel(ceiling).catch(() => {});
        throw ceiling;
      }
      const { done, value } = read;
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      parts.push(value);
      total += value.byteLength;
    }
  } finally {
    deadline.clear();
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const part of parts) {
    out.set(part, off);
    off += part.byteLength;
  }
  return out;
}

export function createDrainDeadline(timeoutMs: number): {
  readonly promise: Promise<typeof STREAM_DRAIN_TIMEOUT>;
  clear(): void;
} {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<typeof STREAM_DRAIN_TIMEOUT>((resolve) => {
    timer = setTimeout(() => resolve(STREAM_DRAIN_TIMEOUT), timeoutMs);
  });
  return {
    promise,
    clear(): void {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}

export function unboundedBodyError(timeoutMs: number): NotImplementedError {
  return new NotImplementedError(
    'net.preview.cross-realm-unbounded-body',
    `cross-realm preview buffers response bodies until end; body did not finish within ${timeoutMs}ms`,
  );
}
