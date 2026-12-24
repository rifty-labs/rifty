/** rifty's inspect against this Node's own over random values; another seed: `INSPECT_SEED=<n>`. */
import nodeUtil from 'node:util';
import nodeVm from 'node:vm';
import { Buffer as RiftyBuffer } from '@riftydev/io';
import { format, inspect, proxyIdentity } from '@riftydev/io/internal';
import { beforeAll, expect, it } from 'vitest';
import { RANDOM_INSPECT } from '../../../tools/node-parity-runner/cases/util/inspect-random.ts';

beforeAll(() => void proxyIdentity());

const SEED = Number(process.env.INSPECT_SEED ?? 20_261_224);
const randomInspect = new Function(`return ${RANDOM_INSPECT}`)() as (
  seed: number,
  realm: Record<string, unknown>,
) => { value(): unknown; options(): object; reads: string[] };
/** An object of another realm, its inspector too. */
const foreign = nodeVm.runInNewContext(
  "(word) => ({ word, [Symbol.for('nodejs.util.inspect.custom')]: (d, o, inspect) => [word, d, typeof o.stylize, inspect(new Map([[1, word]]), o)] })",
) as (word: string) => object;

const text = (run: () => string): string => {
  try {
    return run();
  } catch (error) {
    return `throws ${(error as Error).message}`;
  }
};

it('inspect prints random values as Node prints them', { timeout: 60_000 }, () => {
  const make = (buffer: unknown) =>
    randomInspect(SEED, { Buffer: buffer, custom: nodeUtil.inspect.custom, foreign });
  const [ours, theirs] = [make(RiftyBuffer), make(Buffer)];
  const { stackTraceLimit } = Error;
  const plain = (run: () => string): string => {
    Error.stackTraceLimit = 0;
    try {
      return text(run);
    } finally {
      Error.stackTraceLimit = stackTraceLimit;
    }
  };
  for (let i = 0; i < 2000; i++) {
    const [a, b, options] = [ours.value(), theirs.value(), ours.options()];
    theirs.options();
    const label = `value ${i} of seed ${SEED}`;
    expect(
      plain(() => inspect(a, options)),
      label,
    ).toBe(plain(() => nodeUtil.inspect(b, options)));
    const all = (v: unknown) => ['%s %o %O %d %i %f %j %%', v, v, v, v, v, v, i, v];
    expect(
      plain(() => format(...all(a))),
      label,
    ).toBe(plain(() => nodeUtil.format(...all(b))));
    expect(ours.reads.splice(0), label).toEqual(theirs.reads.splice(0));
  }
});
