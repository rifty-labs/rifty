import { expect, it } from 'vitest';

// The kernel beyond `./internal/rpc` evaluates in the no-COI program's chunk (ADR-0620). An error made
// under a module's top-level frame has V8 re-parse that whole chunk for its stack while an inspector
// has `Runtime` enabled (Playwright; ADR-0620 §Corrections): ~20 ms for the 885 KB chunk. Seen: `new`
// of a global error constructor. Not seen: an error the engine makes (a failing built-in), one made
// through a constructor captured before the patch (`primordials`), a thrown non-error, code that runs
// only in a browser Worker, any module outside the kernel.
const CONSTRUCTORS = [
  'Error',
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'DOMException',
] as const;

it('the kernel beyond its RPC table constructs no error while it evaluates', async () => {
  await import('@riftydev/io');
  await import('./rpc-handlers.ts');
  const made: string[] = [];
  const saved = CONSTRUCTORS.map(
    (name) => [name, Reflect.get(globalThis, name) as object] as const,
  );
  for (const [name, constructor] of saved) {
    const counted = new Proxy(constructor, {
      construct(target, args, newTarget) {
        made.push(`${name}: ${String(args[0])}`);
        return Reflect.construct(target as new (...a: unknown[]) => object, args, newTarget);
      },
    });
    Reflect.set(globalThis, name, counted);
  }
  try {
    await import('./index.ts');
    await import('./internal/index.ts');
  } finally {
    for (const [name, constructor] of saved) Reflect.set(globalThis, name, constructor);
  }
  expect(made).toEqual([]);
});
