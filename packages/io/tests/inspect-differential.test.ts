/**
 * io's `inspect`/`format*` against live Node's on the same values: random ones by seed
 * (`inspect-values.ts`), every option. Both run in this realm, so an identity, a getter and a Proxy
 * are the same for both. What JS cannot know (compat process.md «`util.inspect`») has its own rows below.
 */
import nodeUtil from 'node:util';
import { describe, expect, it } from 'vitest';
import { registerBuiltin } from '../src/builtin-registry.ts';
import { proxyIdentity } from '../src/util/proxy-identity.ts';
// Before the first Proxy, as every product realm does.
proxyIdentity();
registerBuiltin('process', () => process as unknown as Record<string, unknown>);
const { format, formatWithOptions, inspect } = await import('../src/repl/inspect.ts');
const { random, values } = await import('./inspect-values.ts');

const LIVE = process.version === 'v24.16.0';
const SEEDS = Number(process.env.RIFTY_INSPECT_SEEDS ?? 4000);

/** The text, or what the call threw. An error made while printing has no frames: they are the formatter's. */
const outcome = (print: () => string): string => {
  const { stackTraceLimit } = Error;
  Error.stackTraceLimit = 0;
  try {
    return print();
  } catch (error) {
    return `threw ${(error as Error)?.name}: ${(error as Error)?.message}`;
  } finally {
    Error.stackTraceLimit = stackTraceLimit;
  }
};

describe.runIf(LIVE)('inspect prints as live Node v24.16.0', () => {
  it(`random values and options, ${SEEDS} seeds`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const source = values(random(seed));
      const value = source.value();
      const options = source.options() as object;
      const node = outcome(() => nodeUtil.inspect(value, options));
      const own = outcome(() => inspect(value, options));
      if (own !== node) expect({ seed, options, text: own }).toEqual({ seed, options, text: node });
    }
  });

  it(`random values through format directives, ${SEEDS} seeds`, () => {
    const directives = [
      '%s',
      '%d',
      '%i',
      '%f',
      '%j',
      '%o',
      '%O',
      '%c',
      '%%',
      '%x',
      '100%',
      ' text ',
    ];
    for (let seed = 0; seed < SEEDS; seed++) {
      const rand = random(seed);
      const source = values(rand);
      const text = Array.from({ length: Math.floor(rand() * 4) }, () => {
        return directives[Math.floor(rand() * directives.length)];
      }).join('');
      const args = [text, source.value(), source.value()];
      const options = source.options() ?? {};
      const node = outcome(() => nodeUtil.formatWithOptions(options, ...args));
      const own = outcome(() => formatWithOptions(options, ...args));
      if (own !== node)
        expect({ seed, text, options, own }).toEqual({ seed, text, options, own: node });
      const plain = outcome(() => nodeUtil.format(...args));
      expect(outcome(() => format(...args)) === plain, `seed ${seed} ${text}`).toBe(true);
    }
  });
});
