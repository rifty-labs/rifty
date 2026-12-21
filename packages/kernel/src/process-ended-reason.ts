// One reason for every same-realm end. Its stack is fixed text: captured frames keep the process they
// ran in for as long as the parent holds the handle. Made at the first end, not while a module
// evaluates: an error made under a module's top-level frame has V8 re-parse that whole file.
let ended: Error | undefined;

export function endedReason(): Error {
  ended ??= Object.assign(new Error('This operation was aborted'), {
    name: 'AbortError',
    stack: 'AbortError: This operation was aborted',
  });
  return ended;
}
