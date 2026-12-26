/**
 * Counts the errors of this realm that took stack frames, as each is made: every rifty fs error
 * sets `name` (`VfsError`, a sync-RPC reply's carrier) or `code` (`fsError`) by assignment, and the
 * probe's accessors on `Error.prototype` see that assignment and read the new error's stack.
 */
const proto = Error.prototype as unknown as Record<string, unknown>;
const original = (['name', 'code'] as const).map(
  (key) => [key, Object.getOwnPropertyDescriptor(proto, key)] as const,
);
const seen = new WeakSet<object>();
let counting = false;
let framed = 0;
let frameless = 0;

function note(error: object): void {
  if (!counting || seen.has(error)) return;
  seen.add(error);
  if (/\n {4}at /.test(String((error as Error).stack))) framed++;
  else frameless++;
}

for (const key of ['name', 'code'] as const) {
  const fallback = key === 'name' ? 'Error' : undefined;
  Object.defineProperty(proto, key, {
    configurable: true,
    get: () => fallback,
    set(this: object, value: unknown) {
      note(this);
      Object.defineProperty(this, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    },
  });
}

/** `Error.prototype` as it was before this module: for the realm's later files. */
export function restoreErrorPrototype(): void {
  for (const [key, descriptor] of original) {
    if (descriptor === undefined) Reflect.deleteProperty(proto, key);
    else Object.defineProperty(proto, key, descriptor);
  }
}

export interface Frames {
  readonly framed: number;
  readonly frameless: number;
}

/** Counts from now on, until {@link stopCounting}. */
export function startCounting(): void {
  framed = 0;
  frameless = 0;
  counting = true;
}

/** The errors made since {@link startCounting}: with frames, without. */
export function stopCounting(): Frames {
  counting = false;
  return { framed, frameless };
}

/** The errors made while `run` ran. */
export function framesOf(run: () => void): Frames {
  startCounting();
  try {
    run();
  } finally {
    stopCounting();
  }
  return { framed, frameless };
}
