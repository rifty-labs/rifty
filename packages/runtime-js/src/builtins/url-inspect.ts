/**
 * Node v24.16.0's `inspect.custom` of `URL` and `URLSearchParams` (`lib/internal/url.js`) over the
 * browser's own classes. The isolate guest's are Node's, with theirs.
 */
import { primordials } from '@riftydev/io';
import { type InspectOptions, inspect, stripVTControlCharacters } from '@riftydev/io/internal';

const custom: symbol = Symbol.for('nodejs.util.inspect.custom');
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

const urlHooks = {
  URL: {
    [custom](this: URL, depth: unknown, opts: InspectOptions): unknown {
      if (typeof depth === 'number' && depth < 0) return this;
      const { constructor } = this;
      const shown = { __proto__: { constructor } } as unknown as Record<string, unknown>;
      for (let i = 0; i < MEMBERS.length; i++) {
        const key = MEMBERS[i] as (typeof MEMBERS)[number];
        shown[key] = this[key];
      }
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
const forEach = globalThis.URLSearchParams.prototype.forEach as (...args: never[]) => unknown;

/** On the realm's classes, unless they are Node's (they have the hook). */
export function installUrlInspect(): void {
  const realm = globalThis as unknown as Record<string, { prototype: object }>;
  for (const name of ['URL', 'URLSearchParams'] as const) {
    const { prototype } = realm[name] as { prototype: object };
    if (custom in prototype) continue;
    primordials.ObjectDefineProperty(prototype, custom, {
      __proto__: null,
      value: (urlHooks[name] as Record<symbol, unknown>)[custom],
      writable: true,
      enumerable: false,
      configurable: true,
    } as PropertyDescriptor);
  }
}
