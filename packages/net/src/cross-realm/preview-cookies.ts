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
/** Chromium's rounds of a purge: the `Priority`, how many of it stay, whether `Secure` ones go too. */
const PURGE_ROUNDS = [
  ['low', 30, false],
  ['low', 30, true],
  ['medium', 50, false],
  ['high', 70, false],
  ['medium', 50, true],
  ['high', 70, true],
] as const;
/** Chromium's `kPerPartitionDomainMaxCookieBytes`. */
const MAX_PARTITION = 10 * 1024;
/** Chromium notes the use of a cookie once a minute. */
const USE_NOTED_MS = 60_000;
/** Chromium's `kLaxAllowUnsafeMaxAge`. */
const LAX_WRITES_MS = 2 * 60_000;
const MAX_PAIR = 4096;
const MAX_ATTRIBUTE = 1024;
const MAX_AGE_MS = 400 * 24 * 3600 * 1000;

interface Cookie {
  readonly name: string;
  readonly value: string;
  readonly path: string;
  readonly secure: boolean;
  readonly httpOnly: boolean;
  /** `strict`, `lax`, `none`; none of them: `lax`, but new ones go with a write of another site too. */
  readonly sameSite: string;
  /** Beside one of the same name and path that is not. */
  readonly partitioned: boolean;
  readonly priority: string;
  created: number;
  /** Milliseconds since the epoch; a session cookie has none. */
  readonly expires: number | undefined;
  used: number;
}

const MONTHS = 'janfebmaraprmayjunjulaugsepoctnovdec';

/** RFC 6265bis, "Dates": tokens in any order. As Chromium: a day or a year with more behind it is none. */
export function parseCookieDate(text: string): number | undefined {
  let time: RegExpMatchArray | null = null;
  let day = -1;
  let month = -1;
  let year = -1;
  for (const token of text.split(/[\t -/;-@[-`{-~]+/)) {
    if (/^\D/.test(token)) {
      const at = token.length < 3 ? -1 : MONTHS.indexOf(token.slice(0, 3).toLowerCase());
      if (month < 0 && at % 3 === 0) month = at / 3;
    } else if (token.includes(':')) time ??= token.match(/^(\d{1,2}):(\d{1,2}):(\d{1,2})/);
    else if (day < 0 && /^.{1,2}$/.test(token)) day = Number.parseInt(token, 10);
    else if (year < 0 && /^.{1,5}$/.test(token)) year = Number.parseInt(token, 10);
  }
  if (!time || month < 0 || year < 0) return undefined;
  if (year < 100) year += year < 70 ? 2000 : 1900;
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

/** What the prefix of a name promises. `atRoot`: with `Path=/` and no `Domain`. */
function keepsItsPrefix(
  name: string,
  secure: boolean,
  httpOnly: boolean,
  atRoot: boolean,
): boolean {
  const [, host, http] = name.match(/^__(?:secure-|(host-)?(http-)?)/i) ?? [];
  if (!/^__(secure|host|http)-/i.test(name)) return true;
  return secure && (atRoot || !host) && (httpOnly || !http);
}

/**
 * Who asks: a request of the program's site, a navigation from another one by a safe method or not, a
 * script.
 */
export type CookieReader = 'http' | 'cross' | 'cross-write' | 'script';

function goesWith({ httpOnly, sameSite, created }: Cookie, by: CookieReader, now: number): boolean {
  if (by === 'script') return !httpOnly;
  if (by === 'http' || sameSite === 'none') return true;
  return by === 'cross'
    ? sameSite !== 'strict'
    : !/strict|lax/.test(sameSite) && now - created < LAX_WRITES_MS;
}

export class PreviewCookies {
  /** By name, path and partition, in the order of creation. */
  readonly #cookies = new Map<string, Cookie>();
  /** Of pages' sockets, not answered yet (`preview-socket-cookies.ts`): a bridge mounted again goes on. */
  readonly handshakes = new Map<string, { readonly path: string | undefined; head: string }>();

  /** Those an answer to a request for `path` sets, by its headers as sent. */
  take(headers: Iterable<readonly [name: string, value: string]>, path: string): void {
    const lines: string[] = [];
    let date: string | undefined;
    for (const [name, value] of headers)
      if (/^set-cookie$/i.test(name)) lines.push(value);
      else if (/^date$/i.test(name)) date ??= value;
    for (const line of lines) this.set(line, path, false, date);
  }

  /**
   * One `Set-Cookie` of an answer to a request for `path`, or one assignment to `document.cookie`
   * there (`byScript`). `date`: the answer's, `Expires` is by the server's clock.
   */
  set(line: string, path: string, byScript = false, date = ''): void {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: a line with one is dropped.
    if (/[\0-\x08\n-\x1f\x7f]/.test(line)) return;
    const [pair, ...attributes] = line.split(';') as [string, ...string[]];
    const equals = pair.indexOf('=');
    const name = trim(pair.slice(0, Math.max(equals, 0)));
    const value = trim(pair.slice(equals + 1));
    if (!(name || value) || name.length + value.length > MAX_PAIR) return;
    // It would read as another cookie.
    if (!name && (value.includes('=') || /^__(secure|host|http)-/i.test(value))) return;
    if (/\t/.test(name + value)) return;

    // Of two attributes of a name the last counts, an unreadable one too.
    const given = new Map<string, string>();
    for (const attribute of attributes) {
      const at = attribute.indexOf('=');
      const text = at < 0 ? '' : trim(attribute.slice(at + 1));
      const key = trim(at < 0 ? attribute : attribute.slice(0, at)).toLowerCase();
      if (/\t/.test(key + text)) return;
      if (text.length <= MAX_ATTRIBUTE) given.set(key, text);
    }
    const secure = given.has('secure');
    const httpOnly = given.has('httponly');
    const domain = given.get('domain');
    if (domain && domain.replace(/^\./, '').toLowerCase() !== 'localhost') return;
    if (httpOnly && byScript) return;
    const sameSite = given.get('samesite')?.toLowerCase() ?? '';
    const partitioned = given.has('partitioned');
    if (!secure && (sameSite === 'none' || partitioned)) return;
    if (!keepsItsPrefix(name, secure, httpOnly, !domain && given.get('path') === '/')) return;

    const now = Date.now();
    const age = given.get('max-age') ?? '';
    const byDate = parseCookieDate(given.get('expires') ?? '');
    const until = /^[-+]?\d+$/.test(age)
      ? now + Number(age) * 1000
      : byDate && byDate + now - (Date.parse(date) || now);
    const directory = given.get('path');
    const cookie: Cookie = {
      name,
      value,
      path: directory?.startsWith('/') ? directory : defaultPath(path),
      secure,
      httpOnly,
      sameSite,
      partitioned,
      priority: given.get('priority')?.toLowerCase() ?? '',
      created: now,
      expires: until === undefined ? undefined : Math.min(until, now + MAX_AGE_MS),
      used: now,
    };

    const key = `${name};${cookie.path};${partitioned}`;
    const old = this.#live(key, now);
    if (old?.httpOnly && byScript) return;
    // With another value it is a new cookie, the last in order.
    if (old?.value !== value) this.#cookies.delete(key);
    else cookie.created = old.created;
    if (cookie.expires !== undefined && cookie.expires <= now) this.#cookies.delete(key);
    else this.#cookies.set(key, cookie);
    this.#purge(now, partitioned);
  }

  /** The value of `Cookie` for a request to `path`, `''` if there is none. */
  get(path: string, by: CookieReader = 'http'): string {
    const now = Date.now();
    const found: Cookie[] = [];
    for (const key of [...this.#cookies.keys()]) {
      const cookie = this.#live(key, now);
      if (!cookie || !goesWith(cookie, by, now) || !pathMatches(path, cookie.path)) continue;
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

  /** As Chromium does past its limits; a partition has its own. */
  #purge(now: number, partitioned: boolean): void {
    const all = (): [string, Cookie][] =>
      [...this.#cookies].filter(([, cookie]) => cookie.partitioned === partitioned);
    const sizeOf = (some: [string, Cookie][]) =>
      some.reduce((size, [, { name, value }]) => size + name.length + value.length, 0);
    const over = (some: [string, Cookie][]) =>
      some.length > MAX_COOKIES || (partitioned && sizeOf(some) > MAX_PARTITION);
    if (!over(all())) return;
    for (const [key] of all()) this.#live(key, now);
    const left = all().sort(([, a], [, b]) => a.used - b.used);
    if (partitioned) {
      while (over(left)) this.#cookies.delete((left.shift() as [string, Cookie])[0]);
      return;
    }
    if (!over(left)) return;
    let goal = left.length - (MAX_COOKIES - PURGED_AT_ONCE);
    for (const [level, stay, secure] of PURGE_ROUNDS) {
      const there = left.filter(([key, { priority }]) => {
        const known = priority === 'low' || priority === 'high' ? priority : 'medium';
        return known === level && this.#cookies.has(key);
      });
      const spared = secure ? 0 : there.filter(([, cookie]) => cookie.secure).length;
      const most = Math.max(0, Math.min(goal, there.length - Math.max(stay, spared)));
      const gone = there.filter(([, cookie]) => secure || !cookie.secure).slice(0, most);
      for (const [key] of gone) this.#cookies.delete(key);
      goal -= gone.length;
    }
  }
}

const projects = new WeakMap<object, PreviewCookies>();

/** Those of the project `project` stands for: gone with it, or with this page. */
export function cookiesOf(project: object): PreviewCookies {
  const cookies = projects.get(project) ?? new PreviewCookies();
  projects.set(project, cookies);
  return cookies;
}
