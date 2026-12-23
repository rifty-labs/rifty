import { primordials } from '@riftydev/io';

// One reason for every same-realm end. Its stack is fixed text: captured frames keep the process they
// ran in for as long as the parent holds the handle. Made at the first end, not while a module
// evaluates: an error made under a module's top-level frame has V8 re-parse that whole file while an
// inspector has `Runtime` enabled (Playwright; ADR-0620 §Corrections). The first end may follow guest
// code: io's load-time intrinsics, `name` defined, not set (a locked prototype).
const { Error: NativeError, ObjectDefineProperty } = primordials;
let ended: Error | undefined;

export function endedReason(): Error {
  if (ended === undefined) {
    const reason: Error = new NativeError('This operation was aborted');
    ObjectDefineProperty(reason, 'name', {
      __proto__: null,
      value: 'AbortError',
      writable: true,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
    reason.stack = 'AbortError: This operation was aborted';
    ended = reason;
  }
  return ended;
}
