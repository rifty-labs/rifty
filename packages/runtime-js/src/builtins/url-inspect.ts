/**
 * Node v24.16.0's `inspect.custom` of `URL` and `URLSearchParams` (`lib/internal/url.js`) over the
 * browser's own classes. The isolate guest's are Node's, with theirs.
 */
import { primordials } from '@riftydev/io';
import { type InspectOptions, inspect, stripVTControlCharacters } from '@riftydev/io/internal';

const custom: symbol = Symbol.for('nodejs.util.inspect.custom');
const context = Symbol('context');
const P = primordials as typeof primordials & {
  readonly ArrayPrototypeIndexOf: (list: readonly unknown[], item: unknown) => number;
  readonly StringPrototypeIndexOf: (text: string, part: string) => number;
  readonly StringPrototypeStartsWith: (text: string, part: string, at?: number) => boolean;
};
type Stylize = (text: string, style: string) => string;
type Context = InspectOptions & { stylize: Stylize };
const MEMBERS = [
  'href',
  'origin',
  'protocol',
  'username',
  'password',
  'host',
  'hostname',
  'port',
  'pathname',
  'search',
  'searchParams',
  'hash',
] as const;

const OMITTED = 2 ** 32 - 1;
const SCHEMES = ['http:', '', 'https:', 'ws:', 'ftp:', 'wss:', 'file:'];
// A key names the class; a declaration of that name would rename Node's own in the isolate's bundle.
const contexts = {
  URLContext: class {
    declare port: number;
    declare search_start: number;
    declare hash_start: number;
    get hasPort(): boolean {
      return this.port !== OMITTED;
    }
    get hasSearch(): boolean {
      return this.search_start !== OMITTED;
    }
    get hasHash(): boolean {
      return this.hash_start !== OMITTED;
    }
  },
};

const getter = (key: 'href' | 'protocol' | 'username' | 'password' | 'hostname' | 'port') =>
  Object.getOwnPropertyDescriptor(globalThis.URL.prototype, key)?.get as () => string;
/** The class's own getters: Node reads its private field, never what a program put over them. */
const fields = {
  href: getter('href'),
  protocol: getter('protocol'),
  username: getter('username'),
  password: getter('password'),
  hostname: getter('hostname'),
  port: getter('port'),
};

/** Node's `getConstructorOf` (`lib/internal/util.js`): the nearest named class. */
function constructorOf(url: object): { readonly name: string } {
  for (let o: object | null = url; o !== null; o = P.ObjectGetPrototypeOf(o)) {
    const value = P.ObjectGetOwnPropertyDescriptor(o, 'constructor')?.value;
    if (typeof value === 'function' && value.name !== '') return value;
  }
  return globalThis.URL;
}

/** What Node's `URLContext` holds: where its parser, ada, found the parts of `href`. */
export function urlContext(url: URL): object {
  const { StringPrototypeIndexOf: indexOf, StringPrototypeStartsWith: startsWith } = P;
  const read = (key: keyof typeof fields): string => P.ReflectApply(fields[key], url, []) as string;
  const href = read('href');
  const protocol = read('protocol');
  const username = read('username');
  const password = read('password');
  const port = read('port');
  const scheme = P.ArrayPrototypeIndexOf(SCHEMES, protocol);
  const start = protocol.length;
  const authority = startsWith(href, '//', start);
  const userEnd = start + (authority ? 2 : 0) + username.length;
  const hostStart = userEnd + (password === '' ? 0 : password.length + 1);
  const hostEnd = hostStart + (username + password === '' ? 0 : 1) + read('hostname').length;
  const hash = indexOf(href, '#');
  const search = indexOf(href, '?');
  const context = new contexts.URLContext() as unknown as Record<string, unknown>;
  context.href = href;
  context.protocol_end = start;
  context.username_end = userEnd;
  context.host_start = hostStart;
  context.host_end = hostEnd;
  // `/.` stands before a path that would read as a host.
  context.pathname_start =
    hostEnd + (port === '' ? 0 : port.length + 1) + (startsWith(href, '/.//', start) ? 2 : 0);
  context.search_start = search === -1 || (hash !== -1 && hash < search) ? OMITTED : search;
  context.hash_start = hash === -1 ? OMITTED : hash;
  context.port = port === '' ? OMITTED : P.Number(port);
  context.scheme_type = scheme === -1 ? 1 : scheme;
  return context;
}

const urlHooks = {
  URL: {
    [custom](this: URL, depth: unknown, opts: InspectOptions): unknown {
      if (typeof depth === 'number' && depth < 0) return this;
      const constructor = constructorOf(this);
      const shown = { __proto__: { constructor } } as unknown as Record<string, unknown>;
      for (let i = 0; i < MEMBERS.length; i++) {
        const key = MEMBERS[i] as (typeof MEMBERS)[number];
        shown[key] = this[key];
      }
      if (opts.showHidden) (shown as Record<symbol, unknown>)[context] = urlContext(this);
      return `${constructor.name} ${inspect(shown, opts)}`;
    },
  },
  URLSearchParams: {
    [custom](this: URLSearchParams, depth: number | null, ctx: Context): string {
      if (typeof depth === 'number' && depth < 0) return ctx.stylize('[Object]', 'special');
      const inner = depth === null ? { ...ctx } : { ...ctx, depth: depth - 1 };
      let length = -2;
      let line = '';
      let lines = '';
      primordials.ReflectApply(forEach, this, [
        (value: string, key: string) => {
          const text = `${inspect(key, inner)} => ${inspect(value, inner)}`;
          line += line === '' ? text : `, ${text}`;
          lines += lines === '' ? text : `,\n  ${text}`;
          length += stripVTControlCharacters(text).length + 2;
        },
      ]);
      const { name } = this.constructor;
      if (length > (ctx.breakLength as number)) return `${name} {\n  ${lines} }`;
      return line === '' ? `${name} {}` : `${name} { ${line} }`;
    },
  },
};
/** Reading its pairs would use them up; Node prints them. */
function inspectParamsIterator(this: object, depth: unknown, ctx: Context): unknown {
  if (typeof depth === 'number' && depth < 0) return ctx.stylize('[Object]', 'special');
  return `URLSearchParams Iterator { ${ctx.stylize('<items unknown>', 'special')} }`;
}
const forEach = globalThis.URLSearchParams.prototype.forEach as (...args: never[]) => unknown;

/** On the realm's classes, unless they are Node's (they have the hooks). */
export function installUrlInspect(): void {
  const { URL, URLSearchParams } = globalThis;
  if (custom in URL.prototype) return;
  const hook = (prototype: object, value: unknown): void => {
    P.ObjectDefineProperty(prototype, custom, {
      __proto__: null,
      value,
      writable: true,
      enumerable: false,
      configurable: true,
    } as PropertyDescriptor);
  };
  hook(URL.prototype, urlHooks.URL[custom]);
  hook(URLSearchParams.prototype, urlHooks.URLSearchParams[custom]);
  hook(P.ObjectGetPrototypeOf(new URLSearchParams().keys()) as object, inspectParamsIterator);
}
