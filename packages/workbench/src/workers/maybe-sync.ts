/**
 * Owner work that answers in the turn it runs when nothing it waits for is pending (ADR-0667).
 * A `*Now` function returns `MaybeSync`; its result is only returned or handed to these helpers
 * (`pnpm check:maybe-sync`), so a throw now and a rejection later reach the same handler.
 */
export type MaybeSync<T> = T | Promise<T>;

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    ((typeof value === 'object' && value !== null) || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/** A value, or a native Promise: a foreign thenable is adopted. */
function native<T>(value: T | PromiseLike<T>): MaybeSync<T> {
  return isThenable(value) && !(value instanceof Promise) ? Promise.resolve(value) : (value as T);
}

/**
 * `ok` with what `work` gives: now when it gives a value, once it settles when it gives a thenable.
 * `err` takes `work`'s throw or rejection, never `ok`'s. What `ok`/`err` throw is the result's
 * throw now, or its rejection later.
 */
export function chain<T, R = T>(
  work: () => T | PromiseLike<T>,
  ok: (value: T) => R | PromiseLike<R>,
  err?: (error: unknown) => R | PromiseLike<R>,
): MaybeSync<R> {
  let value: T | PromiseLike<T>;
  try {
    value = work();
  } catch (error) {
    if (err === undefined) throw error;
    return native(err(error));
  }
  if (isThenable(value)) return Promise.resolve(value).then(ok, err);
  return native(ok(value));
}

/** `work`, then `final` however it ends; a throw of `final` replaces the outcome (`finally`). */
export function always<T>(work: () => T | PromiseLike<T>, final: () => void): MaybeSync<T> {
  return chain(
    work,
    (value) => {
      final();
      return value;
    },
    (error) => {
      final();
      throw error;
    },
  );
}

/** Each step `next()` gives, one after another until none: in this turn while each answers in it.
 * `next` runs as the step before it settles, so what it finds and decides is one moment. */
export function loop(next: () => (() => MaybeSync<void>) | undefined): MaybeSync<void> {
  for (let step = next(); step !== undefined; step = next()) {
    const ran = native(step());
    if (ran instanceof Promise) return ran.then(() => loop(next));
  }
}

/** `work`'s answer as it is; when that is a Promise, `pending` sees it too. */
export function onLater<T>(
  work: () => T | PromiseLike<T>,
  pending: (answer: Promise<T>) => void,
): MaybeSync<T> {
  const answer = native(work());
  if (answer instanceof Promise) pending(answer);
  return answer;
}

/** For a caller that wants a Promise: `work` still starts now; its throw becomes a rejection. */
export function later<T>(work: () => T | PromiseLike<T>): Promise<T> {
  try {
    return Promise.resolve(work());
  } catch (error) {
    return Promise.reject(error);
  }
}
