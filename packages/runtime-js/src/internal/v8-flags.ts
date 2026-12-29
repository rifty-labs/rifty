/**
 * V8's flags as far as a page can keep to them: `--expose-gc`, whose `gc` collects for real, and those the option
 * table takes without effect. Another flag is refused by name.
 */
import { NotImplementedError, deferTask, loadBuiltin } from '@riftydev/io';
import { NODE_OPTIONS } from './node-option-table.ts';
import { validators } from './node-validators.ts';
import { isSandboxToolchainRealm } from './sandbox-toolchain-realm.ts';

// Before a program replaces them.
const { ArrayBuffer, Promise } = globalThis;

/**
 * Refused the memory of an `ArrayBuffer`, V8 collects all it can before it throws, in this very call, and takes none.
 * The first length it has a number for is far more than there is: 2 ** 34 bytes in Chromium, 2 ** 45 in Node.
 */
function collect(): void {
  for (let bits = 45; bits > 30; bits--)
    try {
      new ArrayBuffer(2 ** bits);
      break;
    } catch (error) {
      if ((error as Error).message === 'Array buffer allocation failed') return;
    }
  throw new NotImplementedError('gc', 'only V8 collects at the request of a page');
}

/** What V8 gives a realm under `--expose-gc`; a collection of any `type` is a full one here. */
const { gc } = {
  gc: (...[given]: unknown[]): unknown => {
    const options = Object(given) as { type?: unknown; execution?: unknown };
    if (options.type === 'major-snapshot') throw new NotImplementedError('gc.major-snapshot');
    if (options.execution !== 'async') return collect();
    return new Promise<void>((done, failed) =>
      deferTask(() => {
        try {
          done(collect());
        } catch (error) {
          failed(error);
        }
      }),
    );
  },
};

/** Of the program that runs in this realm: contexts made from now on get `gc`. */
let exposed = false;
/** On this realm's global, by the program's line. */
let given = false;

export const exposesGc = (): boolean => exposed;

/** V8 gives `gc` to a global it makes under the flag, never to one that is there. */
export function defineGc(global: object, configurable = false): void {
  if (exposed)
    Object.defineProperty(global, 'gc', {
      value: gc,
      writable: true,
      enumerable: true,
      configurable,
    });
}

/** The next program of a realm that several share finds none of the one before it. */
export function startV8Flags(exposeGc: boolean): void {
  if (given) Reflect.deleteProperty(globalThis, 'gc');
  given = exposed = exposeGc;
  defineGc(globalThis, isSandboxToolchainRealm());
}

export function setFlagsFromString(flags: unknown): void {
  validators.validateString(flags, 'flags');
  let expose = exposed;
  for (const flag of (flags as string).split(/\s+/u)) {
    // V8 passes over a word without a dash and stops at two.
    if (flag === '--') break;
    if (!flag.startsWith('-')) continue;
    // It reads `-` and `_` alike, and `no` before a name with a dash or without.
    const name = `--${flag.replace(/^--?|=.*/gu, '').replaceAll('_', '-')}`;
    const on = NODE_OPTIONS.has(name);
    const option = NODE_OPTIONS.get(on ? name : name.replace(/^--no-?/u, '--'));
    if (option === NODE_OPTIONS.get('--expose-gc')) expose = on;
    // Tuning, limits, and what is off already: accepted without effect, as on the line.
    else if (
      !option?.type.startsWith('v8') ||
      (option.support !== 'inert' && (on || option.type !== 'v8'))
    )
      throw new NotImplementedError('v8.setFlagsFromString', `a page cannot set ${flag}`);
  }
  exposed = expose;
}

/**
 * Node collects as it takes a snapshot, and jest's leak detector calls it for that alone. The snapshot itself no page can
 * read: whoever reads the stream is told.
 */
export function getHeapSnapshot(options?: unknown): object {
  if (options !== undefined) {
    validators.validateObject(options, 'options');
    const { exposeInternals = false, exposeNumericValues = false } = options as Options;
    validators.validateBoolean(exposeInternals, 'options.exposeInternals');
    validators.validateBoolean(exposeNumericValues, 'options.exposeNumericValues');
  }
  collect();
  const { Readable } = loadBuiltin('stream') as unknown as typeof import('node:stream');
  return new Readable({
    read() {
      this.destroy(new NotImplementedError('v8.getHeapSnapshot', "no page reads V8's heap"));
    },
  });
}
type Options = { exposeInternals?: unknown; exposeNumericValues?: unknown };
