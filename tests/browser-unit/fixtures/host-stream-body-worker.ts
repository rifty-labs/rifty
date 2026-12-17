import { createHostResponse, fetchHost } from '../../../packages/io/src/index.ts';
import { installFetchKeepalive } from '../../../packages/runtime-js/src/index.ts';

const NativeStream = ReadableStream;
const NativeResponse = Response;
const NativeRequest = Request;
installFetchKeepalive();

async function observe() {
  let pulls = 0;
  const source = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        controller.enqueue(Uint8Array.of(++pulls, 0, 255));
        if (pulls === 2) controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const response = createHostResponse(source);
  await Promise.resolve();
  const before = pulls;
  const bytes = [...new Uint8Array(await response.arrayBuffer())];
  let cancelled: unknown;
  const pending = new ReadableStream({
    cancel(reason) {
      cancelled = reason;
    },
  });
  await createHostResponse(pending).body!.cancel('stop');
  const locked = new ReadableStream();
  locked.getReader();
  const disturbed = new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.of(42));
    },
  });
  const reader = disturbed.getReader();
  await reader.read();
  reader.releaseLock();
  const refused = [
    locked,
    disturbed,
    Object.create(ReadableStream.prototype),
    Object.create(NativeStream.prototype),
  ].map((body) => {
    try {
      createHostResponse(body);
      return false;
    } catch (error) {
      return error instanceof TypeError;
    }
  });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Uint8Array.of(42));
      controller.close();
    },
  });
  const init = { method: 'POST', body, duplex: 'half' };
  const request = new Request(self.location.href, init);
  const rejected = await fetchHost(request).then(
    () => false,
    (error) => error instanceof TypeError,
  );
  const requestInput = [
    rejected,
    request.body === body,
    body.locked,
    await (await fetchHost(new NativeRequest('data:text/plain,native'))).text(),
  ];
  const blob = new Blob(['blob']);
  const sources = [
    blob.stream(),
    new Response('response').body!,
    new Request(self.location.href, { method: 'POST', body: 'request' }).body!,
  ];
  const texts = await Promise.all(sources.map((source) => createHostResponse(source).text()));
  const broken = {
    pull(controller: ReadableStreamDefaultController) {
      controller.error(Error('broken'));
    },
  };
  // Native Response.text() wraps stream errors. Its reader preserves the producer error.
  const native = await new NativeResponse(new NativeStream(broken))
    .text()
    .catch((error) => error.message);
  const wrapped = await createHostResponse(new ReadableStream(broken))
    .text()
    .catch((error) => error.message);
  const failure = await createHostResponse(new ReadableStream(broken))
    .body!.getReader()
    .read()
    .catch((error) => error.message);
  return {
    before,
    bytes,
    cancelled,
    refused,
    requestInput,
    texts,
    failure,
    sameTextError: wrapped === native,
  };
}

void observe().then(
  (result) => self.postMessage(result),
  (error) => self.postMessage(String(error)),
);
