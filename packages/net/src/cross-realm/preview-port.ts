/**
 * The page's client of a server in the project (ADR-0688): one exchange per request, as another process
 * has it, so an answer streams, a server busy or slow is waited for, and its death is told. An upload
 * is whole before it goes out. An HTML answer gets the page's script (ADR-0189, ADR-0690): its head
 * goes at once, its body at its end.
 */
import { DEFAULT_PREVIEW_PREFIX, normalizePreviewPrefix } from '@riftydev/io';
import { type PortHandler, kPreviewBridge } from '../port-registrations.ts';
import type { PreviewRequestFacts } from './preview-request-headers.ts';
import { plainPreviewResponse } from './preview-transport-error.ts';

/** How often a request asks who holds its port. */
const PROBE_MS = 500;

/** Decoded request fields for {@link CrossRealmPortHandler.dispatchStruct}. */
export interface PreviewDispatchStruct {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array | null;
  /** What the browser asks for; a file to save is a navigation to `''`. */
  readonly browser?: PreviewRequestFacts | undefined;
}

export interface CrossRealmPortHandler extends PortHandler {
  /** Takes no new request. One already asked goes on: its server may have closed the port alone. */
  dispose(): void;
  /** For the service worker (ADR-0086): no Request, and the answer decoded. */
  dispatchStruct(req: PreviewDispatchStruct): Promise<Response>;
  /**
   * Its files came, or it is disposed. Rejects with the error of one that did not come: the page keeps
   * that until it is loaded again, so every request of its port fails as well.
   */
  readonly files: Promise<void>;
}

function mediaType(headers: Headers): string {
  return (headers.get('content-type') ?? '').replace(/;.*/, '').trim().toLowerCase();
}

export function bridgeCrossRealmPreview(
  port: number,
  opts: {
    readonly previewPrefix?: string;
    /** Whether the server's realm shares this page's table of ports (ADR-0671), if the page has one. */
    readonly table?: boolean;
    /** Its identity: the bridges of one project share its cookies, in this page's memory (ADR-0732). */
    readonly project?: object;
  } = {},
): CrossRealmPortHandler {
  const prefix = normalizePreviewPrefix(opts.previewPrefix ?? DEFAULT_PREVIEW_PREFIX);
  const { project = {} } = opts;
  let torn = false;
  let stopSockets = (): void => {};
  // A page starts without them (`../page.ts`). Not with the first request: Chromium keeps an `import()`
  // that failed until the page is loaded again.
  const fetched = Promise.all([
    import('./loopback.ts'),
    import('./preview-coding.ts'),
    import('./preview-html.ts'),
    import('./preview-request-headers.ts'),
    import('./preview-cookies.ts'),
    import('./preview-socket-cookies.ts'),
    import('./page-ear.ts'),
  ]);
  const loaded = fetched.then(async ([exchange, coding, html, headers, cookies, sockets, ear]) => {
    // Last: nobody lets go of it where another file did not come.
    const release = await ear.holdEar();
    return [exchange, coding, html, headers, cookies, sockets, ear, release] as const;
  });
  loaded.then(
    ([, , , , { cookiesOf }, { passSockets }, , release]) => {
      if (torn) return release();
      const stop = passSockets(port, cookiesOf(project));
      stopSockets = () => {
        stop();
        release();
      };
    },
    () => {},
  );

  const send = async (
    { url, method, body, browser }: Omit<PreviewDispatchStruct, 'headers'>,
    headers: Iterable<[string, string]>,
    toWorker: boolean,
    signal = new AbortController().signal,
  ): Promise<Response> => {
    const reads = method === 'GET' || method === 'HEAD';
    const bytes = reads ? null : body;
    let response: Response | undefined;
    let release = (): void => {};
    try {
      const [
        { LostAnswer, requestSiblingRealm },
        { withoutCoding },
        { withPageScript },
        { browserHeaders },
        { cookiesOf },
        ,
        { needEar },
      ] = await loaded;
      // The port can be another server's by now.
      if (torn) throw new Error('preview-port bridge disposed');
      release = needEar();
      const sent = new Map(headers);
      let onHead: ((headers: readonly (readonly [string, string])[]) => void) | undefined;
      if (browser) {
        const { hostname } = new URL(url);
        const added = browserHeaders(
          port,
          method,
          sent.get('origin'),
          { ...browser, host: hostname },
          prefix,
        );
        for (const [name, value] of Object.entries(added)) sent.set(name, value);
        const { credentials, from } = browser;
        // The project's cookies are those of `localhost`: `127.0.0.1` has none of them.
        const named = hostname === 'localhost';
        if (
          named &&
          (credentials === 'include' || (credentials === 'same-origin' && from === port))
        ) {
          const cookies = cookiesOf(project);
          const { pathname } = new URL(url);
          // Only a page of another site is named without a port. One that hides itself may be the program's.
          const outside = from === undefined && added.referer !== undefined;
          const cookie = cookies.get(
            pathname,
            outside ? (reads ? 'cross' : 'cross-write') : 'http',
          );
          if (cookie) sent.set('cookie', cookie);
          onHead = (answered) => cookies.take(answered, pathname);
        }
      }
      // Chromium decodes no answer of a service worker: `withoutCoding` does what comes coded all the same.
      sent.delete('accept-encoding');
      const ask = () =>
        requestSiblingRealm(
          port,
          {
            url,
            method,
            headers: [...sent],
            body: bytes && new Response(bytes as BodyInit).body,
            signal,
          },
          PROBE_MS,
          new Error(`nothing listens on port ${port}`),
          opts.table,
          undefined,
          onHead,
        );
      response = await ask().catch((error) => {
        // A page's once, as its browser does where a connection it had ends without an answer; never a form.
        if (!(error instanceof LostAnswer) || !reads || !toWorker) throw error;
        return ask();
      });
      const type = mediaType(response.headers);
      // The page's own `httpGet` decodes for itself, as in Node.
      if (toWorker) response = withoutCoding(response);
      // A page or a frame has the script. A program that asks, and a file that is saved, have the answer as it is.
      if (!response.body || browser?.mode !== 'navigate' || !browser.destination) return response;
      return withPageScript(response, type, port, prefix);
    } catch (err) {
      // The server's connection ends with an answer nobody reads.
      response?.body?.cancel().catch(() => {});
      return plainPreviewResponse(err instanceof Error ? err.message : String(err), 502, 'bridge');
    } finally {
      release();
    }
  };

  const handler = (async (request: Request): Promise<Response> => {
    const { url, method, headers, signal } = request;
    const body = torn ? null : request.body && new Uint8Array(await request.arrayBuffer());
    return send({ url, method, body }, headers, false, signal);
  }) as CrossRealmPortHandler;
  Object.defineProperty(handler, kPreviewBridge, { value: true });
  handler.dispatchStruct = (req) => send(req, Object.entries(req.headers), true);
  let disposed = (): void => {};
  const gone = new Promise<void>((resolve) => {
    disposed = resolve;
  });
  const files = Promise.race([fetched.then(() => {}), gone]);
  // Its requests tell it too; a caller may not ask.
  files.catch(() => {});
  Object.defineProperty(handler, 'files', { value: files });
  handler.dispose = (): void => {
    torn = true;
    disposed();
    stopSockets();
  };
  return handler;
}
