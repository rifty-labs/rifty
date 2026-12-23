/** Node v24.16.0 `lib/buffer.js` `Buffer.prototype[inspect.custom]` (`<Buffer 01 02 …>`). */
import { type Buffer, getInspectMaxBytes } from '../buffer.ts';
import { primordials } from '../primordials/node-primordials.ts';
import type { Inspect, InspectOptions } from '../util/inspect.ts';
import { getOwnNonIndexProperties } from './inspect-bindings.ts';

const {
  ObjectPrototypeHasOwnProperty,
  RegExpPrototypeSymbolReplace,
  StringPrototypeSlice,
  StringPrototypeTrim,
  SymbolFor,
} = primordials as unknown as {
  ObjectPrototypeHasOwnProperty(o: object, key: PropertyKey): boolean;
  RegExpPrototypeSymbolReplace(re: RegExp, s: string, by: string): string;
  StringPrototypeTrim(s: string): string;
  StringPrototypeSlice(s: string, from: number, to?: number): string;
  SymbolFor(key: string): symbol;
};

export function installBufferInspect(BufferClass: typeof Buffer, utilInspect: Inspect): void {
  (BufferClass.prototype as unknown as Record<symbol, unknown>)[
    SymbolFor('nodejs.util.inspect.custom')
  ] = function inspect(this: Buffer, _: unknown, ctx?: InspectOptions): string {
    const max = getInspectMaxBytes();
    const shown = this.length > max ? max : this.length;
    const hex = (this as unknown as { hexSlice(start: number, end: number): string }).hexSlice(
      0,
      shown,
    );
    let str = StringPrototypeTrim(RegExpPrototypeSymbolReplace(/(.{2})/g, hex, '$1 '));
    const remaining = this.length - max;
    if (remaining > 0) str += ` ... ${remaining} more byte${remaining > 1 ? 's' : ''}`;
    if (ctx) {
      const keys = getOwnNonIndexProperties(this, ctx.showHidden ? 0 : 2);
      const own = { __proto__: null } as unknown as Record<PropertyKey, unknown>;
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i] as string;
        own[key] = (this as unknown as Record<PropertyKey, unknown>)[key];
      }
      if (keys.length > 0) {
        if (this.length !== 0) str += ', ';
        // '[Object: null prototype] {'.length === 26
        str += StringPrototypeSlice(
          utilInspect(own, { ...ctx, breakLength: Number.POSITIVE_INFINITY, compact: true }),
          27,
          -2,
        );
      }
    }
    let name = 'Buffer';
    try {
      const { constructor } = this as { constructor?: { name: string } };
      if (typeof constructor === 'function' && ObjectPrototypeHasOwnProperty(constructor, 'name'))
        name = (constructor as { name: string }).name;
    } catch {
      // Node's: the default name.
    }
    return `<${name} ${str}>`;
  };
}
