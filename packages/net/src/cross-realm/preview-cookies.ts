/**
 * The cookies of one project, as Chromium keeps them for `http://localhost` (RFC 6265bis): one store for
 * all its ports. The browser keeps none for the preview: a page cannot read `Set-Cookie` of a `Response`,
 * and a service worker is given no `Cookie`.
 *
 * Strings are header bytes (Latin-1), as `node:http` has them. What is not accepted is dropped without a
 * word, as a browser does.
 */

/** Chromium's `kDomainMaxCookies` and `kDomainPurgeCookies`. */
const MAX_COOKIES = 180;
const PURGED_AT_ONCE = 30;
/** Chromium notes the use of a cookie once a minute. */
const USE_NOTED_MS = 60_000;
const MAX_PAIR = 4096;
const MAX_ATTRIBUTE = 1024;
const MAX_AGE_MS = 400 * 24 * 3600 * 1000;

interface Cookie {
  readonly name: string;
  readonly value: string;
  readonly path: string;
  readonly secure: boolean;
  readonly httpOnly: boolean;
  /** Milliseconds since the epoch; a session cookie has none. */
  readonly expires: number | undefined;
  used: number;
}

const MONTHS = 'janfebmaraprmayjunjulaugsepoctnovdec';

/** RFC 6265bis, "Dates": tokens in any order. */
export function parseCookieDate(text: string): number | undefined {
  let time: RegExpMatchArray | null = null;
  let day = 0;
  let month = -1;
  let year = -1;
  for (const token of text.split(/[\t -/;-@[-`{-~]+/)) {
    if (!time) {
      time = token.match(/^(\d{1,2}):(\d{1,2}):(\d{1,2})(?!\d)/);
      if (time) continue;
    }
    if (!day && /^\d{1,2}(?!\d)/.test(token)) {
      day = Number.parseInt(token, 10);
      continue;
    }
    if (month < 0) {
      const at = token.length < 3 ? -1 : MONTHS.indexOf(token.slice(0, 3).toLowerCase());
      if (at >= 0 && at % 3 === 0) {
        month = at / 3;
        continue;
      }
    }
    if (year < 0 && /^\d{2,4}(?!\d)/.test(token)) {
      year = Number.parseInt(token, 10);
      if (year < 100) year += year < 70 ? 2000 : 1900;
    }
  }
  if (!time || month < 0 || year < 0) return undefined;
  const [hour, minute, second] = time.slice(1).map(Number) as [number, number, number];
  if (day < 1 || hour > 23 || minute > 59 || second > 59) return undefined;
  const date = Date.UTC(year, month, day, hour, minute, second);
  return new Date(date).getUTCDate() === day ? date : undefined;
}

/** The directory of a request's path. */
const defaultPath = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';

const pathMatches = (request: string, path: string): boolean =>
  request.startsWith(path) &&
  (request.length === path.length || path.endsWith('/') || request[path.length] === '/');

const trim = (text: string): string => text.replace(/^[ \t]+|[ \t]+$/g, '');

/** What the prefix of a name promises. A cookie without a name is held to it by its value. */
function keepsItsPrefix(
  name: string,
  { secure, httpOnly, path }: Cookie,
  hasDomain: boolean,
): boolean {
  const lower = name.toLowerCase();
  const isHost = lower.startsWith('__host-');
  if (!isHost && !lower.startsWith('__secure-') && !lower.startsWith('__http-')) return true;
  if (!secure || (isHost && (hasDomain || path !== '/'))) return false;
  return httpOnly || !(lower.startsWith('__http-') || lower.startsWith('__host-http-'));
}

export class PreviewCookies {
  /** By name and path, in the order of creation. */
  readonly #cookies = new Map<string, Cookie>();

  /**
   * One `Set-Cookie` of an answer to a request for `path`, or one assignment to `document.cookie`
   * there (`byScript`).
   */
  set(line: string, path: string, byScript = false): void {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: a line with one is dropped.
    if (/[\0-\x08\n-\x1f\x7f]/.test(line)) return;
    const [pair, ...attributes] = line.split(';') as [string, ...string[]];
    const equals = pair.indexOf('=');
    const name = trim(pair.slice(0, Math.max(equals, 0)));
    const value = trim(pair.slice(equals + 1));
    if (!(name || value) || name.length + value.length > MAX_PAIR) return;

    // Of two attributes of a name the last counts, an unreadable one too.
    const given = new Map<string, string>();
    for (const attribute of attributes) {
      const at = attribute.indexOf('=');
      const text = at < 0 ? '' : trim(attribute.slice(at + 1));
      const key = trim(at < 0 ? attribute : attribute.slice(0, at)).toLowerCase();
      if (text.length <= MAX_ATTRIBUTE) given.set(key, text);
    }
    if ([name, value, ...given].flat().some((part) => part.includes('\t'))) return;
    const secure = given.has('secure');
    const httpOnly = given.has('httponly');
    const domain = given.get('domain');
    if (domain && domain.replace(/^\./, '').toLowerCase() !== 'localhost') return;
    if (httpOnly && byScript) return;
    if (!secure && (given.get('samesite')?.toLowerCase() === 'none' || given.has('partitioned')))
      return;

    const now = Date.now();
    const age = given.get('max-age') ?? '';
    const until = /^[-+]?\d+$/.test(age)
      ? now + Number(age) * 1000
      : parseCookieDate(given.get('expires') ?? '');
    const directory = given.get('path');
    const cookie: Cookie = {
      name,
      value,
      path: directory?.startsWith('/') ? directory : defaultPath(path),
      secure,
      httpOnly,
      expires: until === undefined ? undefined : Math.min(until, now + MAX_AGE_MS),
      used: now,
    };
    if (!keepsItsPrefix(name || value, cookie, !!domain)) return;

    const key = `${name};${cookie.path}`;
    const old = this.#live(key, now);
    if (old?.httpOnly && byScript) return;
    // With another value it is a new cookie, the last in order.
    if (old?.value !== value) this.#cookies.delete(key);
    if (cookie.expires !== undefined && cookie.expires <= now) this.#cookies.delete(key);
    else this.#cookies.set(key, cookie);
    this.#purge(now);
  }

  /** The value of `Cookie` for a request to `path`, `''` if there is none; for a script without `HttpOnly`. */
  get(path: string, byScript = false): string {
    const now = Date.now();
    const found: Cookie[] = [];
    for (const key of [...this.#cookies.keys()]) {
      const cookie = this.#live(key, now);
      if (!cookie || (byScript && cookie.httpOnly) || !pathMatches(path, cookie.path)) continue;
      if (now - cookie.used > USE_NOTED_MS) cookie.used = now;
      found.push(cookie);
    }
    return found
      .sort((a, b) => b.path.length - a.path.length)
      .map(({ name, value }) => (name ? `${name}=${value}` : value))
      .join('; ');
  }

  #live(key: string, now: number): Cookie | undefined {
    const cookie = this.#cookies.get(key);
    if (cookie?.expires === undefined || cookie.expires > now) return cookie;
    this.#cookies.delete(key);
    return undefined;
  }

  #purge(now: number): void {
    if (this.#cookies.size <= MAX_COOKIES) return;
    for (const key of [...this.#cookies.keys()]) this.#live(key, now);
    if (this.#cookies.size <= MAX_COOKIES) return;
    // Those without `Secure` go first. `Priority` is not kept.
    const byUse = [...this.#cookies].sort(
      ([, a], [, b]) => Number(a.secure) - Number(b.secure) || a.used - b.used,
    );
    for (const [key] of byUse.slice(0, byUse.length - (MAX_COOKIES - PURGED_AT_ONCE)))
      this.#cookies.delete(key);
  }
}
