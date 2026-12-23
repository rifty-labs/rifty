/**
 * An `lstat` as the RPC carries it (`JSON.stringify`), split into a template and its numbers
 * (ADR-0628): the template is shared by every stat of one shape, the numbers live in the entry.
 * A reader puts `String(n)` back at each mark — exactly what `JSON.stringify` writes for a finite
 * number — so the text it parses is the RPC's, byte for byte.
 */
import { MARK } from './layout.ts';

/** Structure tokens; keys are strings, so they never collide. */
const NUM = 0;
const NULL = 1;
const TRUE = 2;
const FALSE = 3;
const OPEN = 4;
const CLOSE = 5;

type Token = string | number;
const MAX_SHAPES = 64;

export interface Shape {
  readonly template: string;
  /** Where the writer interned the template (0 = not yet). */
  blob: number;
}

/**
 * Walk `value` as `JSON.stringify` would, numbers into `numbers`. Records tokens when `tokens` is
 * being built (`at` = its length), else matches them; -1 = mismatch, or a value this walk leaves to
 * `JSON.stringify` itself (strings, arrays, `null`, `toJSON`, inherited keys).
 */
function walk(
  value: Record<string, unknown>,
  tokens: Token[],
  at: number,
  record: boolean,
  numbers: number[],
): number {
  let i = at;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) return -1;
    const item = value[key];
    if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue;
    let token: Token;
    let nested = false;
    if (typeof item === 'number') {
      token = Number.isFinite(item) ? NUM : NULL;
      if (token === NUM) numbers.push(item);
    } else if (typeof item === 'boolean') token = item ? TRUE : FALSE;
    else if (
      typeof item === 'object' &&
      item !== null &&
      !Array.isArray(item) &&
      typeof (item as { toJSON?: unknown }).toJSON !== 'function'
    ) {
      token = OPEN;
      nested = true;
    } else return -1;
    if (record) tokens.push(key, token);
    else if (tokens[i] !== key || tokens[i + 1] !== token) return -1;
    i += 2;
    if (!nested) continue;
    i = walk(item as Record<string, unknown>, tokens, i, record, numbers);
    if (i < 0) return -1;
    if (record) tokens.push(CLOSE);
    else if (tokens[i] !== CLOSE) return -1;
    i++;
  }
  return i;
}

function render(tokens: readonly Token[]): string {
  let out = '{';
  let first = true;
  for (const token of tokens) {
    if (typeof token === 'string') {
      out += `${first ? '' : ','}${JSON.stringify(token)}:`;
      first = false;
    } else if (token === NUM) out += MARK;
    else if (token === NULL) out += 'null';
    else if (token === TRUE) out += 'true';
    else if (token === FALSE) out += 'false';
    else if (token === OPEN) {
      out += '{';
      first = true;
    } else {
      out += '}';
      first = false;
    }
  }
  return `${out}}`;
}

export class StatShapes {
  #shapes: Array<{ readonly tokens: Token[]; readonly shape: Shape }> = [];
  /** The numbers of the last {@link shape} call, in template order. */
  readonly numbers: number[] = [];

  /** Forget every shape (the writer's interned templates are gone). */
  clear(): void {
    this.#shapes = [];
  }

  /** `stat`'s shape (template), its numbers in {@link numbers}; `null` when it has none. */
  shape(stat: object): Shape | null {
    const numbers = this.numbers;
    if (typeof (stat as { toJSON?: unknown }).toJSON === 'function') return null;
    for (const known of this.#shapes) {
      numbers.length = 0;
      const end = walk(stat as Record<string, unknown>, known.tokens, 0, false, numbers);
      if (end === known.tokens.length) return known.shape;
    }
    numbers.length = 0;
    // A store whose stats keep changing shape: past a few dozen, its entries are opaque.
    if (this.#shapes.length >= MAX_SHAPES) return null;
    const tokens: Token[] = [];
    if (walk(stat as Record<string, unknown>, tokens, 0, true, numbers) < 0) {
      numbers.length = 0;
      return null;
    }
    const shape: Shape = { template: render(tokens), blob: 0 };
    this.#shapes.push({ tokens, shape });
    return shape;
  }
}
