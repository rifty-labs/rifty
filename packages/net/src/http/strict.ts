/**
 * What Node's parser refuses, and what a raw `net.Server` answers: few programs meet either. The start
 * bundle asks whether a head is an ordinary one (`methods.ts`), this file judges the others. Loaded with
 * the first of them, and imports nothing, as `wire.ts`.
 */
import type { NotImplementedError } from '@riftydev/io';
import type { setTimeout } from '@riftydev/io/internal';
import type { HeaderPairs, PortAnswer, PortRequest, headerIn } from '../port-exchange.ts';
import type { isHttpToken, parseError } from './client-headers.ts';
import type { IncomingMessage, ServerResponse } from './node-messages.ts';
import type { Reply } from './reply.ts';
import type { HttpServer } from './server.ts';

export type EmitRequest = (server: HttpServer, req: IncomingMessage, res: ServerResponse) => void;

export interface StrictTools {
  readonly methods: readonly string[];
  readonly parseError: typeof parseError;
  readonly isHttpToken: typeof isHttpToken;
  readonly headerIn: typeof headerIn;
  readonly Reply: typeof Reply;
  readonly NotImplementedError: typeof NotImplementedError;
  /** rifty's own: a program may have put a fake clock in the realm by now. */
  readonly setTimeout: typeof setTimeout;
}

/** What Node's client reads of a raw server, and writes to it. */
export interface RawExchange {
  write(chunk: Uint8Array): void;
  head(text: string): Uint8Array;
  readonly body: ReadableStream<Uint8Array> | null;
  end(): Promise<PortAnswer>;
}

/** `RE_TE_CHUNKED`: what makes Node's client write chunks. */
const CHUNKED = /(?:^|\W)chunked(?:$|\W)/i;
const VERSION = /^HTTP\/(?:0\.9|1\.[01]|2\.0) /;
const latin1 = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));
const trimmed = (value: string): string => value.replace(/^[\t ]+|[\t ]+$/g, '');

export function strictOver(tools: StrictTools) {
  const { methods, parseError, isHttpToken, headerIn, Reply } = tools;

  /** What Node's parser finds wrong with the head of a request. */
  function headError(
    method: string,
    target: string,
    headers: Iterable<readonly [string, string]>,
  ): Error | undefined {
    if (!methods.includes(method))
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
  function framingError(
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
        if (coding) return bad("Content-Length can't be present with Transfer-Encoding");
        length = trimmed(value);
        if (!length) return bad('Empty Content-Length');
        if (!/^\d+$/.test(length)) return bad('Invalid character in Content-Length');
        if (BigInt(length) >= 2n ** 64n) return bad('Content-Length overflow');
      } else if (/^transfer-encoding$/i.test(name)) {
        if (length !== undefined)
          return bad("Transfer-Encoding can't be present with Content-Length", 'TRANSFER_ENCODING');
        coding = [coding, trimmed(value) && value].filter(Boolean).join();
      }
    }
    // `chunked` once, and last.
    const codings = coding
      ?.toLowerCase()
      .split(',')
      .map((name) => name.replace(/^[\t ]+| +$/g, ''));
    return response || !coding || !codings || codings.indexOf('chunked') === codings.length - 1
      ? undefined
      : bad('Request has invalid `Transfer-Encoding`', 'TRANSFER_ENCODING');
  }

  /** Of bytes past the request's end: Node's parser reads the next one in them. */
  function excessError(headers: HeaderPairs): Error {
    return /(?:^|,)\s*close\s*(?:,|$)/i.test(headerIn(headers, 'connection') ?? '')
      ? parseError('Data after `Connection: close`', 'HPE_CLOSED_CONNECTION')
      : parseError('Invalid method encountered', 'HPE_INVALID_METHOD');
  }

  /** What Node's client finds wrong with the head of an answer. */
  function answerError(head: string): Error | undefined {
    const [line = '', ...lines] = head.split('\r\n');
    if (!line.startsWith('HTTP/'))
      return parseError('Expected HTTP/, RTSP/ or ICE/', 'HPE_INVALID_CONSTANT');
    if (!VERSION.test(line)) return parseError('Invalid HTTP version', 'HPE_INVALID_VERSION');
    if (!/^\S+ \d{3}(?: |$)/.test(line))
      return parseError(
        / \d{3}/.test(line) ? 'Invalid response status' : 'Invalid status code',
        'HPE_INVALID_STATUS',
      );
    const headers = lines.map((text): [string, string] => {
      const colon = Math.max(0, text.indexOf(':'));
      return [text.slice(0, colon), text.slice(colon + 1)];
    });
    const token = 'HPE_INVALID_HEADER_TOKEN';
    if (headers.some(([name]) => !isHttpToken(name)))
      return parseError('Invalid header token', token);
    if (headers.some(([, value]) => /[^\t -~\x80-\xff]/.test(value)))
      return parseError('Invalid header value char', token);
    return framingError(headers, true);
  }

  /** A program's request to a `net.Server`, whose `gone` ends its socket. */
  function rawExchange(request: PortRequest, gone: () => void): RawExchange {
    const reply = new Reply(request.method, 64 * 1024, {
      whole: () => {},
      gone,
      interim: request.interim,
      refuses: answerError,
    });
    // What came before the reply took its first byte.
    let start = '';
    let refusal: unknown;
    const chunked = CHUNKED.test(headerIn(request.headers, 'transfer-encoding') ?? '');
    return {
      write(chunk) {
        if (refusal) return;
        let bytes = chunk;
        // Node's parser passes line ends before a head.
        if (!start) while (bytes[0] === 13 || bytes[0] === 10) bytes = bytes.subarray(1);
        for (const byte of bytes.subarray(0, 5 - start.length)) start += String.fromCharCode(byte);
        try {
          reply.write(bytes);
        } catch (err) {
          // What this client cannot take is its error: the server wrote it rightly.
          refusal = err;
          gone();
        }
      },
      head: latin1,
      body: chunked ? inChunks(request.body) : request.body,
      async end() {
        if (refusal) throw refusal;
        if (!reply.started && !'HTTP/'.startsWith(start)) throw answerError(start);
        reply.end();
        return reply.response;
      },
    };
  }

  function inChunks(body: ReadableStream<Uint8Array> | null): ReadableStream<Uint8Array> {
    const reader = body?.getReader();
    return new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          for (;;) {
            const next = await reader?.read();
            if (!next || next.done) break;
            const size = next.value.byteLength;
            if (!size) continue;
            for (const part of [latin1(`${size.toString(16)}\r\n`), next.value, latin1('\r\n')])
              controller.enqueue(part);
            return;
          }
          controller.enqueue(latin1('0\r\n\r\n'));
          controller.close();
        },
        cancel: (reason) => reader?.cancel(reason),
      },
      { highWaterMark: 0 },
    );
  }

  /** What a browser never sends. */
  function outsideRefusal(method: string): Error {
    const [feature, reason] =
      method === 'GET' || method === 'HEAD'
        ? ['body', `a browser sends no body with ${method}`]
        : ['method', method === 'CONNECT' ? 'no tunnel is opened' : `a browser sends no ${method}`];
    return new tools.NotImplementedError(`http.request.${feature}`, reason);
  }

  /** Longer than a client that goes on without its `100` does: the AWS SDK waits 6 s. */
  function awaitContinue(waits: () => boolean, refuse: (error: Error) => void) {
    return tools.setTimeout(() => {
      if (waits())
        refuse(
          new tools.NotImplementedError(
            'http.request.expect',
            "a browser tells of no 100, and the program waits for 'continue' or 'information' to send its body",
          ),
        );
    }, 10_000);
  }

  /** `_http_server.js` `parserOnIncoming`, once there is a response. */
  const emitRequest: EmitRequest = (server, req, res) => {
    const { expect, host } = req.headers;
    const refuse = (status: number, headers?: readonly string[]): void => {
      res.writeHead(status, headers);
      res.end();
    };
    if (server.requireHostHeader && host === undefined) refuse(400, ['Connection', 'close']);
    else if (expect === undefined) server.emit('request', req, res);
    else if (/(?:^|\W)100-continue(?:$|\W)/i.test(String(expect))) {
      res._expect_continue = true;
      if (server.emit('checkContinue', req, res)) return;
      res.writeContinue();
      server.emit('request', req, res);
    } else if (!server.emit('checkExpectation', req, res)) refuse(417);
  };

  return { headError, emitRequest, excessError, rawExchange, outsideRefusal, awaitContinue };
}
