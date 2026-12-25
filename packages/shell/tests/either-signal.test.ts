import { expect, it } from 'vitest';
import { eitherSignal } from '../src/abort-race.ts';

it('aborts with the first of two signals, for its reason', () => {
  for (const which of [0, 1]) {
    const from = [new AbortController(), new AbortController()] as const;
    const { signal } = eitherSignal(from[0].signal, from[1].signal);
    expect(signal.aborted).toBe(false);
    from[which]?.abort('first');
    from[1 - which]?.abort('second');
    expect([signal.aborted, signal.reason]).toEqual([true, 'first']);
  }
});

it('is aborted from the start where one of them is', () => {
  const live = new AbortController().signal;
  for (const pair of [
    [AbortSignal.abort('gone'), live] as const,
    [live, AbortSignal.abort('gone')] as const,
  ])
    expect(eitherSignal(...pair).signal.reason).toBe('gone');
});

it('no longer hears them once left', () => {
  const [one, two] = [new AbortController(), new AbortController()];
  const { signal, leave } = eitherSignal(one.signal, two.signal);
  leave();
  one.abort();
  two.abort();
  expect(signal.aborted).toBe(false);
});
