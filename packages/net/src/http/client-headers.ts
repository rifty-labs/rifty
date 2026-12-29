/**
 * Outgoing header store of the client `ClientRequest` — Node's `OutgoingMessage`
 * header members (`setHeader`…`setHeaders`) with Node 24's validation and error
 * codes/messages. Values keep their original type (numbers, arrays); the wire
 * form is derived once, when the headers are sent.
 */
import { loadBuiltin } from '@riftydev/io';

export type OutgoingHeaderValue = string | number | readonly (string | number)[];

// Node `checkIsHttpToken` / `checkInvalidHeaderChar` (`_http_common.js`).
const TOKEN = /^[\^_`a-zA-Z\-0-9!#$%&'*+.|~]+$/;
const INVALID_HEADER_CHAR = /[^\t\x20-\x7e\x80-\xff]/;

export function received(value: unknown): string {
  if (value === null || value === undefined) return `Received ${String(value)}`;
  if (typeof value === 'function') return `Received function ${value.name}`;
  if (typeof value === 'object') {
    const name = (value as { constructor?: { name?: string } }).constructor?.name;
    return name ? `Received an instance of ${name}` : 'Received [object Object]';
  }
  let shown =
    typeof value === 'string'
      ? `'${value}'`
      : typeof value === 'bigint'
        ? `${value}n`
        : Object.is(value, -0)
          ? '-0'
          : String(value);
  if (shown.length > 28) shown = `${shown.slice(0, 25)}...`;
  return `Received type ${typeof value} (${shown})`;
}

export function nodeError<E extends Error>(error: E, code: string): E & { code: string } {
  return Object.assign(error, { code });
}

export function invalidArgType(name: string, expected: string, value: unknown): TypeError {
  return nodeError(
    // Node: a dotted name is a "property".
    new TypeError(
      `The "${name}" ${name.includes('.') ? 'property' : 'argument'} must be ${expected}. ${received(value)}`,
    ),
    'ERR_INVALID_ARG_TYPE',
  );
}

/** `ERR_INVALID_ARG_VALUE`: `The <what>. Received <inspected value>`. */
export function invalidArgValue(what: string, value: unknown): TypeError {
  const inspect = loadBuiltin('util')?.inspect as ((value: unknown) => string) | undefined;
  return nodeError(
    new TypeError(`The ${what}. Received ${inspect?.(value) ?? String(value)}`),
    'ERR_INVALID_ARG_VALUE',
  );
}

export function outOfRange(name: string, range: string, value: unknown): RangeError {
  return nodeError(
    new RangeError(
      `The value of "${name}" is out of range. It must be ${range}. Received ${String(value)}`,
    ),
    'ERR_OUT_OF_RANGE',
  );
}

export function assertCount(value: unknown, name: string): void {
  if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value);
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value);
  if (value < 0 || value > Number.MAX_SAFE_INTEGER)
    throw outOfRange(name, `>= 0 && <= ${Number.MAX_SAFE_INTEGER}`, value);
}

export function assertBoolean(value: unknown, name: string): void {
  if (typeof value !== 'boolean') throw invalidArgType(`options.${name}`, 'of type boolean', value);
}

/** `_http_client.js:283`: of the answer's parser. */
export function checkParserOptions(options: Readonly<Record<string, unknown>>): void {
  const { maxHeaderSize } = options;
  if (maxHeaderSize !== undefined) assertCount(maxHeaderSize, 'maxHeaderSize');
  for (const name of ['insecureHTTPParser', 'joinDuplicateHeaders'])
    if (options[name] !== undefined) assertBoolean(options[name], name);
}

export function invalidHttpToken(label: string, name: unknown): TypeError {
  return nodeError(
    new TypeError(`${label} must be a valid HTTP token ["${String(name)}"]`),
    'ERR_INVALID_HTTP_TOKEN',
  );
}

/** llhttp's, as Node tells it. */
export function parseError(reason: string, code: string): Error {
  return Object.assign(new Error(`Parse Error: ${reason}`), { code, reason });
}

export function isHttpToken(value: string): boolean {
  return TOKEN.test(value);
}

/** `_http_client.js:281` */
export function requestMethod(method: unknown): string {
  if (method !== null && method !== undefined && typeof method !== 'string')
    throw invalidArgType('options.method', 'of type string', method);
  if (method && !isHttpToken(method)) throw invalidHttpToken('Method', method);
  return method ? method.toUpperCase() : 'GET';
}

export function headersSent(verb: 'set' | 'remove' | 'append' | 'render'): Error {
  return nodeError(
    new Error(`Cannot ${verb} headers after they are sent to the client`),
    'ERR_HTTP_HEADERS_SENT',
  );
}

export function validateName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !name || !TOKEN.test(name)) {
    throw invalidHttpToken('Header name', name);
  }
}

export function validateValue(name: string, value: unknown): void {
  if (value === undefined) {
    throw nodeError(
      new TypeError(`Invalid value "undefined" for header "${name}"`),
      'ERR_HTTP_INVALID_HEADER_VALUE',
    );
  }
  if (INVALID_HEADER_CHAR.test(String(value))) {
    throw nodeError(
      new TypeError(`Invalid character in header content ["${name}"]`),
      'ERR_INVALID_CHAR',
    );
  }
}

function validateString(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw invalidArgType(name, 'of type string', value);
}

/** Lowercased name → [name as given, value], insertion-ordered (Node's `kOutHeaders`). */
export class OutgoingHeaders {
  private readonly entries = new Map<string, [string, OutgoingHeaderValue]>();
  /** Set once the headers are sent; every mutation then throws `ERR_HTTP_HEADERS_SENT`. */
  sent = false;
  /** Node makes its store at the first name set, and keeps it when the last one is removed. */
  used = false;

  set(name: unknown, value: unknown): void {
    if (this.sent) throw headersSent('set');
    validateName(name);
    validateValue(name, value);
    this.used = true;
    this.entries.set(name.toLowerCase(), [name, value as OutgoingHeaderValue]);
  }

  append(name: unknown, value: unknown): void {
    if (this.sent) throw headersSent('append');
    validateName(name);
    validateValue(name, value);
    this.used = true;
    const entry = this.entries.get(name.toLowerCase());
    if (entry === undefined) {
      this.entries.set(name.toLowerCase(), [name, value as OutgoingHeaderValue]);
      return;
    }
    // Node turns the stored value into an array and pushes onto it in place.
    if (!Array.isArray(entry[1])) entry[1] = [entry[1] as string | number];
    const values = entry[1] as (string | number)[];
    if (Array.isArray(value)) values.push(...(value as (string | number)[]));
    else values.push(value as string | number);
  }

  /** Node `setHeaders(Headers | Map)`: `set-cookie` entries are collected into one array. */
  setAll(headers: unknown): void {
    if (this.sent) throw headersSent('set');
    const like = headers as { keys?: unknown; get?: unknown } | null | undefined;
    if (
      !like ||
      Array.isArray(like) ||
      typeof like.keys !== 'function' ||
      typeof like.get !== 'function'
    ) {
      throw invalidArgType('headers', 'an instance of Headers or Map', headers);
    }
    const cookies: unknown[] = [];
    for (const [key, value] of headers as Iterable<[string, unknown]>) {
      if (key === 'set-cookie') {
        if (Array.isArray(value)) cookies.push(...(value as unknown[]));
        else cookies.push(value);
        continue;
      }
      this.set(key, value);
    }
    if (cookies.length > 0) this.set('set-cookie', cookies);
  }

  get(name: unknown): OutgoingHeaderValue | undefined {
    validateString(name, 'name');
    return this.entries.get(name.toLowerCase())?.[1];
  }

  has(name: unknown): boolean {
    validateString(name, 'name');
    return this.entries.has(name.toLowerCase());
  }

  remove(name: unknown): void {
    validateString(name, 'name');
    if (this.sent) throw headersSent('remove');
    this.entries.delete(name.toLowerCase());
  }

  /** Null-prototype object; array values shared by reference, as Node's `getHeaders()`. */
  toObject(): Record<string, OutgoingHeaderValue> {
    const out: Record<string, OutgoingHeaderValue> = Object.create(null);
    for (const [key, [, value]] of this.entries) out[key] = value;
    return out;
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  rawNames(): string[] {
    return [...this.entries.values()].map(([name]) => name);
  }

  /** [name, value] as set: what Node's `_storeHeader` renders. */
  given(): [string, OutgoingHeaderValue][] {
    return [...this.entries.values()];
  }

  /** `processHeader`: a pair per array element, but of a cookie, and of the names in `unique`, one. */
  wire(unique?: { has(name: string): boolean } | null): [string, string][] {
    const pairs: [string, string][] = [];
    for (const [key, [name, value]] of this.entries) {
      if (Array.isArray(value) && ((key === 'cookie' && value.length > 1) || unique?.has(key)))
        pairs.push([name, value.join('; ')]);
      else if (Array.isArray(value)) for (const v of value) pairs.push([name, String(v)]);
      else pairs.push([name, String(value)]);
    }
    return pairs;
  }
}

/** Arrays of a rendered head, which Node reads at once: the program may change its own later. */
export function snapshot(value: unknown): unknown {
  return Array.isArray(value) ? value.map(snapshot) : value;
}

export function rawHeaderPairs(
  headers: readonly unknown[],
  unique: Parameters<OutgoingHeaders['wire']>[0],
): [string, string][] {
  const probe = new OutgoingHeaders();
  const pairs: [string, string][] = [];
  const add = (name: unknown, value: unknown): void => {
    probe.set(name, value);
    for (const pair of probe.wire(unique)) pairs.push(pair);
    probe.remove(name);
  };
  if (headers.length > 0 && Array.isArray(headers[0])) {
    for (const entry of headers as unknown[][]) add(entry[0], entry[1]);
  } else {
    for (let i = 0; i < headers.length; i += 2) add(headers[i], headers[i + 1]);
  }
  return pairs;
}

export function streamWriteAfterEndError(): Error {
  return Object.assign(new Error('write after end'), { code: 'ERR_STREAM_WRITE_AFTER_END' });
}

export function streamDestroyedError(method: string): Error {
  return Object.assign(new Error(`Cannot call ${method} after a stream was destroyed`), {
    code: 'ERR_STREAM_DESTROYED',
  });
}

export function streamAlreadyFinishedError(method: string): Error {
  return Object.assign(new Error(`Cannot call ${method} after a stream was finished`), {
    code: 'ERR_STREAM_ALREADY_FINISHED',
  });
}

/** Whether a head has `name`: rendered already, or as it is to be. */
export const sends = (
  wire: readonly [string, string][] | null,
  headers: OutgoingHeaders,
  name: string,
): boolean => (wire ? wire.some(([key]) => key.toLowerCase() === name) : !!headers.get(name));
