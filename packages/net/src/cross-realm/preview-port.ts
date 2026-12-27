/**
 * The page's client of a server in the project (ADR-0688): one exchange per request, as another process
 * has it, so an answer streams, a server busy or slow is waited for, and its death is told. An upload
 * is whole before it goes out. A `text/html` answer gets the page's script (ADR-0189, ADR-0690): its
 * head goes at once, its body at its end.
 */
import { DEFAULT_PREVIEW_PREFIX, normalizePreviewPrefix } from '@riftydev/io';
import { type PortHandler, kPreviewBridge } from '../port-registrations.ts';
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
  readonly browser?: { readonly mode: string; readonly destination: string } | undefined;
}

export interface CrossRealmPortHandler extends PortHandler {
  /** Takes no new request. One already asked goes on: its server may have closed the port alone. */
  dispose(): void;
  /** For the service worker (ADR-0086): no Request, and the answer decoded. */
  dispatchStruct(req: PreviewDispatchStruct): Promise<Response>;
}

function mediaType(headers: Headers): string | null {
  const ct = headers.get('content-type');
  if (ct === null) return null;
  return ct.split(';', 1)[0]?.trim().toLowerCase() ?? null;
}

export function bridgeCrossRealmPreview(
  port: number,
  opts: {
    readonly previewPrefix?: string;
    /** Whether the server's realm shares this page's table of ports (ADR-0671), if the page has one. */
    readonly table?: boolean;
  } = {},
): CrossRealmPortHandler {
  const prefix = normalizePreviewPrefix(opts.previewPrefix ?? DEFAULT_PREVIEW_PREFIX);
  let torn = false;
  // A page starts without them (`../page.ts`). Not with the first request: Chromium keeps an `import()`
  // that failed until the page is loaded again.
  const loaded = Promise.all([
    import('./loopback.ts'),
    import('./preview-coding.ts'),
    import('./preview-html.ts'),
  ]);
  loaded.catch(() => {});

  const send = async (
    { url, method, body, browser }: Omit<PreviewDispatchStruct, 'headers'>,
    headers: Iterable<[string, string]>,
    toWorker: boolean,
    signal = new AbortController().signal,
  ): Promise<Response> => {
    const bytes = method === 'GET' || method === 'HEAD' ? null : body;
    let response: Response | undefined;
    try {
      const [{ requestSiblingRealm }, { withoutCoding }, { withPageScript }] = await loaded;
      // The port can be another server's by now.
      if (torn) throw new Error('preview-port bridge disposed');
      response = await requestSiblingRealm(
        port,
        {
          url,
          method,
          // Chromium decodes no answer of a service worker: `withoutCoding` does what comes coded all the same.
          headers: [...headers].filter(([name]) => name !== 'accept-encoding'),
          body: bytes && new Response(bytes as BodyInit).body,
          signal,
        },
        PROBE_MS,
        new Error(`nothing listens on port ${port}`),
        opts.table,
      );
      const html = response.body !== null && mediaType(response.headers) === 'text/html';
      // The page's own `httpGet` decodes for itself, as in Node.
      if (toWorker || html) response = withoutCoding(response);
      // A file is saved without the script.
      const saves = browser?.mode === 'navigate' && browser.destination === '';
      return html && !saves ? withPageScript(response, port, prefix) : response;
    } catch (err) {
      // The server's connection ends with an answer nobody reads.
      response?.body?.cancel().catch(() => {});
      return plainPreviewResponse(err instanceof Error ? err.message : String(err), 502, 'bridge');
    }
  };

  const handler = (async (request: Request): Promise<Response> => {
    const { url, method, headers, signal } = request;
    const body = torn ? null : request.body && new Uint8Array(await request.arrayBuffer());
    return send({ url, method, body }, headers, false, signal);
  }) as CrossRealmPortHandler;
  Object.defineProperty(handler, kPreviewBridge, { value: true });
  handler.dispatchStruct = (req) => send(req, Object.entries(req.headers), true);
  handler.dispose = (): void => {
    torn = true;
  };
  return handler;
}
