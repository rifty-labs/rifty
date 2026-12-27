/** Takes the `content-encoding` off an answer for the preview's page: Chromium leaves it on what a service worker answers. */
import { NotImplementedError } from '@riftydev/io';

export type BodyReader = Pick<ReadableStreamDefaultReader<Uint8Array>, 'read' | 'cancel'>;

const FORMATS = { gzip: 'gzip', 'x-gzip': 'gzip', deflate: 'deflate' } as const;
type Coding = keyof typeof FORMATS;
const isCoding = (name: string): name is Coding => Object.hasOwn(FORMATS, name);
const REFUSED = ['br', 'zstd'];

/** In the order they were put on. With a name it does not know, `identity` too, Chromium takes none off. */
function codingsOf(headers: Headers): Coding[] {
  const names = (headers.get('content-encoding') ?? '').toLowerCase().split(/\s*,\s*/);
  if (!names.every((name) => isCoding(name) || REFUSED.includes(name))) return [];
  const refused = names.filter((name) => !isCoding(name));
  if (refused.length > 0) {
    const feature = 'net.preview.content-encoding';
    console.error('[rifty/net] preview cannot decode an answer', { feature, refused });
    throw new NotImplementedError(
      feature,
      `content-encoding "${refused.join(', ')}": the preview decodes only gzip and deflate`,
    );
  }
  return names.filter(isCoding);
}

/** Servers mean two formats by `deflate`, with a head and without: Chromium takes both. */
async function deflateOf(body: BodyReader): Promise<[CompressionFormat, BodyReader]> {
  let head = new Uint8Array();
  while (head.length < 2) {
    const { done, value } = await body.read();
    if (done) break;
    head = new Uint8Array(await new Blob([head, value as Uint8Array<ArrayBuffer>]).arrayBuffer());
  }
  const [a = 0, b = 0] = head;
  let first: Uint8Array | undefined = head;
  return [
    (a & 15) === 8 && ((a << 8) | b) % 31 === 0 ? 'deflate' : 'deflate-raw',
    {
      read: async () => {
        if (!first?.length) return body.read();
        const value = first;
        first = undefined;
        return { done: false, value };
      },
      cancel: (reason) => body.cancel(reason),
    },
  ];
}

/**
 * Decodes as Chromium does a body cut short: what there is of it. `DecompressionStream` fails there and
 * drops what nobody took yet, so its end waits, behind an empty part, until all is taken.
 */
function decoded(coded: BodyReader, coding: Coding): BodyReader {
  let whole = false;
  const open = async () => {
    const [format, body] =
      FORMATS[coding] === 'deflate' ? await deflateOf(coded) : (['gzip', coded] as const);
    const source = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          const { done, value } = await body.read();
          if (!done) controller.enqueue(value);
          else if (whole) controller.close();
          else {
            whole = true;
            controller.enqueue(new Uint8Array());
          }
        },
        // The decoder failed: the server may have more to send.
        cancel: (reason) => body.cancel(reason),
      },
      // Asked for more, the decoder has taken all before.
      { highWaterMark: 0 },
    );
    return source.pipeThrough<Uint8Array>(new DecompressionStream(format) as never).getReader();
  };
  let out: ReturnType<typeof open> | undefined;
  return {
    async read() {
      out ??= open();
      try {
        return await (await out).read();
      } catch (err) {
        if (!whole) throw err;
        return { done: true, value: undefined };
      }
    },
    cancel: (reason) => coded.cancel(reason),
  };
}

/** The page sees the headers as they came, `content-length` of the coded body among them: as in Chromium. */
export function withoutCoding(response: Response): Response {
  if (response.body === null) return response;
  const codings = codingsOf(response.headers);
  if (codings.length === 0) return response;
  const reader = codings.reduceRight<BodyReader>(decoded, response.body.getReader());
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
  return new Response(body, response);
}
