import { primordials } from '../primordials/node-primordials.ts';
import { asyncContext as cell } from './async-context.ts';

const { Promise: NativePromise } = primordials;
const defineProperty = primordials.ObjectDefineProperty as typeof Object.defineProperty;
const getOwnPropertyDescriptor =
  primordials.ObjectGetOwnPropertyDescriptor as typeof Object.getOwnPropertyDescriptor;
const reflectDefineProperty = primordials.ReflectDefineProperty as typeof Reflect.defineProperty;
const reflectDeleteProperty = primordials.ReflectDeleteProperty as typeof Reflect.deleteProperty;
const setPrototypeOf = primordials.ReflectSetPrototypeOf as typeof Reflect.setPrototypeOf;
const getPrototypeOf = primordials.ObjectGetPrototypeOf as typeof Object.getPrototypeOf;

const asyncGenerator = getPrototypeOf(async function* () {}).prototype as object;
/** What `activateAsyncContext` wraps. */
const WRAPPED: readonly { readonly target: object; readonly name: string }[] = [
  { target: NativePromise.prototype, name: 'then' },
  { target: NativePromise, name: 'resolve' },
  { target: NativePromise, name: 'reject' },
  { target: NativePromise, name: 'all' },
  { target: NativePromise, name: 'race' },
  { target: NativePromise, name: 'any' },
  { target: NativePromise, name: 'try' },
  { target: globalThis, name: 'queueMicrotask' },
  { target: asyncGenerator, name: 'next' },
  { target: asyncGenerator, name: 'return' },
  { target: asyncGenerator, name: 'throw' },
];

/**
 * For a realm whose next program is another process: what puts its slots back as they are now, and ends the
 * `AsyncLocalStorage` this one turns on. `false`: one cannot go back, the realm has to go.
 */
export function captureAsyncContext(): () => boolean {
  const { active, blind } = cell;
  const slots: (PropertyDescriptor | undefined)[] = [];
  for (let i = 0; i < WRAPPED.length; i++) {
    const { target, name } = WRAPPED[i] as (typeof WRAPPED)[number];
    const slot = getOwnPropertyDescriptor(target, name);
    if (slot) setPrototypeOf(slot, null); // read back beside what the program put on `Object.prototype`
    defineProperty(slots, i, { __proto__: null, value: slot } as PropertyDescriptor);
  }
  const putBack = (): boolean => {
    let back = true;
    for (let i = 0; i < WRAPPED.length; i++) {
      const { target, name } = WRAPPED[i] as (typeof WRAPPED)[number];
      const slot = slots[i];
      back =
        (slot ? reflectDefineProperty(target, name, slot) : reflectDeleteProperty(target, name)) &&
        back;
    }
    return back;
  };
  return () => {
    cell.blind = blind;
    // On before it (the no-COI page's, ADR-0748): what it put over the wrappers ends with it. A slot it locked
    // stays as it left it: the wrappers stay too, so the realm need not go, and the page's servers with it.
    if (active) {
      putBack();
      return true;
    }
    if (!cell.active || cell.evals) return true;
    cell.active = false;
    return putBack();
  };
}
