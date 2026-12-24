/** Node v24.16.0's `Buffer.prototype[inspect.custom]`, `inspect` too (`lib/buffer.js`). */
import { loadBuiltin } from './builtin-registry.ts';
import { primordials } from './primordials/node-primordials.ts';
import { constants, getOwnNonIndexProperties, hexOf } from './repl/engine-details.ts';

const P = primordials as typeof primordials & {
  readonly MathMin: (...values: number[]) => number;
  readonly ObjectPrototypeHasOwnProperty: (self: unknown, key: PropertyKey) => boolean;
};
type Options = Record<string, unknown>;
type InspectFn = (value: unknown, options: Options) => string;

export function installInspect(prototype: object, maxBytes: () => number): void {
  const custom = P.Symbol.for('nodejs.util.inspect.custom');
  const hook = {
    // The formatter's own `inspect`, its third argument, past Node's `length` of 2: no import, so a
    // bundle with `Buffer` alone carries no formatter.
    inspect(this: Uint8Array, _depth: unknown, ctx: Options, ...rest: [InspectFn?]): string {
      const max = maxBytes();
      const { length } = this;
      let text = hexOf(this, P.MathMin(max, length), ' ');
      const remaining = length - max;
      if (remaining > 0) text += ` ... ${remaining} more byte${remaining > 1 ? 's' : ''}`;
      if (ctx) {
        const filter = ctx.showHidden ? constants.ALL_PROPERTIES : constants.ONLY_ENUMERABLE;
        const keys = getOwnNonIndexProperties(this, filter);
        if (keys.length > 0) {
          const extras = { __proto__: null } as unknown as Record<PropertyKey, unknown>;
          for (let i = 0; i < keys.length; i++) {
            const key = keys[i] as PropertyKey;
            extras[key] = (this as unknown as Record<PropertyKey, unknown>)[key];
          }
          if (length !== 0) text += ', ';
          const print = rest[0] ?? (loadBuiltin('util') as { inspect: InspectFn }).inspect;
          const options = { ...ctx, breakLength: Number.POSITIVE_INFINITY, compact: true };
          // Past `[Object: null prototype] {` and its closing brace.
          text += P.StringPrototypeSlice(print(extras, options), 27, -2);
        }
      }
      let name: unknown = 'Buffer';
      try {
        const { constructor } = this;
        if (
          typeof constructor === 'function' &&
          P.ObjectPrototypeHasOwnProperty(constructor, 'name')
        )
          name = constructor.name;
      } catch {
        // Node's: the default name.
      }
      return `<${P.String(name)} ${text}>`;
    },
  }.inspect;
  P.ObjectDefineProperty(hook, 'name', {
    __proto__: null,
    value: 'inspect',
    configurable: true,
  } as PropertyDescriptor);
  const own = prototype as Record<PropertyKey, unknown>;
  own[custom] = hook;
  own.inspect = hook;
}
