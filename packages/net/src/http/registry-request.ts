import { type Buffer, NotImplementedError } from '@riftydev/io';
import { Headers } from '@riftydev/io/internal';
import { isHttpToken } from './client-headers.ts';
import { maxHeaderSize } from './methods.ts';

export interface RegistryRequest {
  method: string;
  path: string;
  headers: Headers;
  close: boolean;
  body?: Uint8Array<ArrayBuffer>;
}

export function unsupported(feature: string): never {
  throw new NotImplementedError(`http.registry.socket.${feature}`);
}

// Chromium's HTTP/1.1 transport must buffer the audit POST. Bound decoded upload bytes
// independently of the number of writes and chunk frames.
const maxUpload = 16 * 1024 * 1024;
function requestLine(line: string) {
  const match = /^([A-Z]+) (\/[!-~]*) HTTP\/1\.1$/.exec(line);
  if (line.startsWith('CONNECT ')) unsupported('CONNECT');
  if (line.startsWith('PRI ')) unsupported('HTTP2');
  if (!match) unsupported('HTTP1.1');
  const method = match[1]!;
  const path = match[2]!;
  if (path.startsWith('//') || /[#\\]/.test(path)) unsupported('target');
  return { method, path };
}
function requestHead(request: { method: string; path: string }, fields: string[], authority: URL) {
  const { method, path } = request;
  const headers = new Headers();
  for (const field of fields) {
    const i = field.indexOf(':');
    const name = field.slice(0, i).toLowerCase();
    const value = field.slice(i + 1);
    if (i <= 0 || !isHttpToken(name) || /[^\t\x20-\x7e\x80-\xff]/.test(value))
      unsupported('headers');
    headers.append(name, value);
  }
  const host = headers.get('host')?.toLowerCase();
  const defaultPort = authority.protocol === 'https:' ? 443 : 80;
  if (
    host !== authority.host &&
    (authority.port || host !== `${authority.hostname}:${defaultPort}`)
  )
    unsupported('host');
  const connection = (headers.get('connection') ?? '')
    .toLowerCase()
    .split(',')
    .map((t) => t.trim());
  if (headers.has('upgrade') || connection.includes('upgrade')) unsupported('upgrade');
  if (connection.some((t) => t !== 'close' && t !== 'keep-alive' && t !== ''))
    unsupported('connection');
  if (headers.has('expect')) unsupported('expect');
  if (headers.has('trailer')) unsupported('trailers');
  const length = headers.get('content-length');
  const transfer = headers.get('transfer-encoding');
  if (length !== null && (!/^\d+$/.test(length) || transfer !== null))
    unsupported('content-length');
  if (transfer !== null && transfer.toLowerCase() !== 'chunked') unsupported('transfer-encoding');
  if ((method === 'GET' || method === 'HEAD') && (transfer !== null || Number(length) > 0))
    unsupported('body');
  for (const key of [
    'host',
    'connection',
    'transfer-encoding',
    'content-length',
    'keep-alive',
    'te',
  ])
    headers.delete(key);
  return {
    head: { method, path, headers, close: connection.includes('close') },
    length: Number(length),
    chunked: transfer !== null,
  };
}

/** One origin-form request. Never interpret excess bytes as another request. */
export class RequestDecoder {
  #line = '';
  #request: ReturnType<typeof requestLine> | undefined;
  #lines: string[] = [];
  #bytes = 0;
  #head: RegistryRequest | undefined;
  #state: 'head' | 'size' | 'data' | 'delimiter' | 'end' | 'complete' = 'head';
  #remaining = 0;
  #chunked = false;
  #body = new Uint8Array(0);
  #used = 0;

  get partial() {
    return this.#bytes !== 0;
  }

  write(chunk: Buffer, authority: URL): RegistryRequest | undefined {
    let pos = 0;
    while (pos < chunk.length) {
      if (this.#state === 'complete') unsupported('pipelining');
      if (this.#state === 'data') {
        const count = Math.min(this.#remaining, chunk.length - pos);
        const size = this.#used + count;
        if (size > this.#body.length) {
          const next = new Uint8Array(Math.min(maxUpload, Math.max(size, this.#body.length * 2)));
          next.set(this.#body);
          this.#body = next;
        }
        this.#body.set(chunk.subarray(pos, pos + count), this.#used);
        this.#used = size;
        pos += count;
        this.#remaining -= count;
        if (!this.#remaining) this.#state = this.#chunked ? 'delimiter' : 'complete';
        continue;
      }
      const lf = chunk.indexOf(10, pos);
      const until = lf < 0 ? chunk.length : lf + 1;
      this.#bytes += until - pos;
      if (this.#bytes > maxHeaderSize) unsupported('headerSize');
      this.#line += chunk.toString('latin1', pos, until);
      pos = until;
      if (lf < 0) {
        if (
          this.#state === 'head' &&
          !this.#request &&
          !/^[A-Z]+(?: [^\r\n]*\r?)?$/.test(this.#line)
        )
          unsupported('HTTP1.1');
        break;
      }
      if (!this.#line.endsWith('\r\n')) unsupported('CRLF');
      const line = this.#line.slice(0, -2);
      this.#line = '';
      this.#accept(line, authority);
    }
    if (this.#state !== 'complete') return;
    const req = this.#head!;
    if (this.#used) req.body = this.#body.subarray(0, this.#used);
    return req;
  }

  #accept(line: string, authority: URL) {
    if (this.#state === 'head') {
      if (!this.#request) {
        this.#request = requestLine(line);
        return;
      }
      if (line) {
        this.#lines.push(line);
        return;
      }
      const { head, length, chunked } = requestHead(this.#request, this.#lines, authority);
      this.#head = head;
      this.#chunked = chunked;
      this.#remaining = length;
      this.#state = chunked ? 'size' : length ? 'data' : 'complete';
    } else if (this.#state === 'size') {
      if (!/^[0-9a-f]+$/i.test(line)) unsupported('chunkSize');
      this.#remaining = Number.parseInt(line, 16);
      this.#state = this.#remaining ? 'data' : 'end';
    } else {
      if (line) unsupported(this.#state === 'end' ? 'trailers' : 'CRLF');
      this.#state = this.#state === 'end' ? 'complete' : 'size';
    }
    if (this.#remaining > maxUpload - this.#used) unsupported('uploadSize');
  }
}
