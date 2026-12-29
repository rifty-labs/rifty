/**
 * The realm's `DOMException`: each has a `stack`, as Node's. Chromium gives one to those it makes
 * itself, none to `new DOMException()`. `{ name, cause }` is Node's own second argument. rifty's own
 * modules make theirs with this one.
 */
import { primordials } from '@riftydev/io';
import { runtimeProxy } from './proxy-identity.ts';

const Native = globalThis.DOMException;
const captureStackTrace = primordials.ErrorCaptureStackTrace as typeof Error.captureStackTrace;
const make = Reflect.construct;
const { defineProperty, hasOwn } = Object;

export const DOMException: typeof Native = runtimeProxy(Native, {
  construct: function construct(target, args, heir) {
    const options = args[1];
    const own = typeof options === 'object' && options !== null;
    if (own) {
      const { name } = options;
      args[1] = { toString: () => `${name}` };
    }
    const made = make(target, args, heir);
    // The isolate's is Node's own.
    if (!hasOwn(made, 'stack')) captureStackTrace(made, construct);
    if (own && 'cause' in options)
      defineProperty(made, 'cause', {
        __proto__: null,
        value: options.cause,
        writable: true,
        configurable: true,
      } as PropertyDescriptor);
    return made;
  },
});

/** Browser hosts. */
export function installDomException(): void {
  if (hasOwn(new Native(), 'stack')) return;
  globalThis.DOMException = DOMException;
  Native.prototype.constructor = DOMException;
}
