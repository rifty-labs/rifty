import { realmRecord } from '@riftydev/io';
import type { PreviewTransportErrorSource } from '@riftydev/io';

function previewTransportErrors(): WeakMap<Response, PreviewTransportErrorSource> {
  const key = Symbol.for('rifty.net.preview-transport-errors.v1');
  const host = realmRecord as {
    [key: symbol]: WeakMap<Response, PreviewTransportErrorSource> | undefined;
  };
  host[key] ??= new WeakMap();
  return host[key];
}

/** Tag a rifty-synthesized transport Response out-of-band without mutating HTTP headers. */
export function markPreviewTransportError(
  response: Response,
  source: PreviewTransportErrorSource,
): Response {
  previewTransportErrors().set(response, source);
  return response;
}

/** Read out-of-band rifty transport-error provenance, or undefined for real upstream responses. */
export function getPreviewTransportError(
  response: Response,
): PreviewTransportErrorSource | undefined {
  return previewTransportErrors().get(response);
}

/** Build a plain-text preview transport response, tagging provenance out-of-band when supplied. */
export function plainPreviewResponse(
  text: string,
  status: number,
  transportError?: PreviewTransportErrorSource,
): Response {
  const resp = new Response(text, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
  return transportError === undefined ? resp : markPreviewTransportError(resp, transportError);
}
