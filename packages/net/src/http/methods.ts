import { parseError } from './client-headers.ts';

/**
 * `node:http.METHODS` + `http.maxHeaderSize` static surface.
 *
 * `METHODS` is a faithful copy of Node v24's sorted HTTP method list, read by
 * per-verb routers (`http.METHODS.includes(req.method)`). Like `STATUS_CODES`,
 * parity pins a stable membership subset (not the exact count) so a future Node
 * adding a verb does not falsely fail. Kept a plain mutable array to match
 * Node's own export shape.
 *
 * `maxHeaderSize` mirrors Node's 16384-byte default. ADVISORY ONLY (compat ⚠️):
 * rifty frames HTTP through the SW/fetch bridge, which the runtime cannot make
 * enforce this limit — never claim header-framing enforcement from this value.
 */
export const METHODS: string[] = [
  'ACL',
  'BIND',
  'CHECKOUT',
  'CONNECT',
  'COPY',
  'DELETE',
  'GET',
  'HEAD',
  'LINK',
  'LOCK',
  'M-SEARCH',
  'MERGE',
  'MKACTIVITY',
  'MKCALENDAR',
  'MKCOL',
  'MOVE',
  'NOTIFY',
  'OPTIONS',
  'PATCH',
  'POST',
  'PROPFIND',
  'PROPPATCH',
  'PURGE',
  'PUT',
  'QUERY',
  'REBIND',
  'REPORT',
  'SEARCH',
  'SOURCE',
  'SUBSCRIBE',
  'TRACE',
  'UNBIND',
  'UNLINK',
  'UNLOCK',
  'UNSUBSCRIBE',
];

export const maxHeaderSize = 16384;

/** The parser's own: a program may change `http.METHODS`. */
export const KNOWN_METHODS: readonly string[] = [...METHODS];

/** What Node's parser finds wrong with the head of a request. */
export function headError(
  method: string,
  target: string,
  headers: Iterable<readonly [string, string]>,
): Error | undefined {
  if (!KNOWN_METHODS.includes(method))
    return parseError('Invalid method encountered', 'HPE_INVALID_METHOD');
  const wrong = !/^[/*a-z]/i.test(target)
    ? 'Unexpected start char in url'
    : /^[a-z]/i.test(target) && !/^[a-z]+:\/\//i.test(target)
      ? 'Unexpected char in url schema'
      : /[^!-~]/.test(target)
        ? 'Invalid char in url path'
        : /^[a-z]+:\/\/[^/?]*[^\w.!$&'()*+,;=:@%[\]~/?-]/i.test(target)
          ? 'Unexpected char in url server'
          : undefined;
  return wrong ? parseError(wrong, 'HPE_INVALID_URL') : framingError(headers);
}

/** `response`: it may come in any coding, to the end of its connection. */
export function framingError(
  headers: Iterable<readonly [string, string]>,
  response = false,
): Error | undefined {
  let length: string | undefined;
  let coding: string | undefined;
  const bad = (reason: string, header = 'CONTENT_LENGTH'): Error =>
    parseError(reason, `HPE_INVALID_${header}`);
  for (const [name, value] of headers) {
    if (/^content-length$/i.test(name)) {
      if (length !== undefined)
        return parseError('Duplicate Content-Length', 'HPE_UNEXPECTED_CONTENT_LENGTH');
      if (coding !== undefined)
        return bad("Content-Length can't be present with Transfer-Encoding");
      length = value.replace(/^[\t ]+|[\t ]+$/g, '');
      if (!length) return bad('Empty Content-Length');
      if (!/^\d+$/.test(length)) return bad('Invalid character in Content-Length');
      if (Number(length) > Number.MAX_SAFE_INTEGER) return bad('Content-Length overflow');
    } else if (/^transfer-encoding$/i.test(name)) {
      if (length !== undefined)
        return bad("Transfer-Encoding can't be present with Content-Length", 'TRANSFER_ENCODING');
      coding = coding === undefined ? value : `${coding},${value}`;
    }
  }
  // Once, and last.
  return response ||
    coding === undefined ||
    /^(?:(?!\bchunked\b).)*(?<=^|,)\s*chunked\s*$/i.test(coding)
    ? undefined
    : bad('Request has invalid `Transfer-Encoding`', 'TRANSFER_ENCODING');
}
