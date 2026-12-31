import { keepTimers } from '@riftydev/io/internal';
import { afterEach, expect, it, vi } from 'vitest';
import { strict } from './strict-tools.ts';

const { setTimeout, clearTimeout, setInterval, clearInterval } = globalThis;

afterEach(() => {
  keepTimers(undefined);
  Object.assign(globalThis, { setTimeout });
});

it("a program's fake clock does not hold the refusal of a request that waits for 'continue'", async () => {
  let due!: () => void;
  const own = vi.fn((run: () => void) => {
    due = run;
    return 1;
  });
  keepTimers({
    setTimeout: own as unknown as typeof setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  const fake = vi.fn(() => 2);
  const refuse = vi.fn();
  const { awaitContinue } = await strict();
  Object.assign(globalThis, { setTimeout: fake });
  awaitContinue(() => true, refuse);
  expect(fake).not.toHaveBeenCalled();
  expect(own).toHaveBeenCalledWith(expect.any(Function), 10_000);
  due();
  expect(refuse).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('http.request.expect') }),
  );
});
