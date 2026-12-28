import { realmRecord } from '@riftydev/io';
import { afterEach, expect, it } from 'vitest';
import { assertGuestAlive, atGuestDeath, guestDied, isGuestDead } from './internal/index.ts';

afterEach(() => {
  Reflect.deleteProperty(realmRecord, '__riftyGuestDeath__');
});

it('a program dies once: what waits for its death runs at the first call only', () => {
  let ran = 0;
  atGuestDeath(() => ran++);
  const cancel = atGuestDeath(() => ran++);
  cancel();
  expect(isGuestDead()).toBe(false);
  guestDied();
  guestDied();
  expect(ran).toBe(1);
  expect(isGuestDead()).toBe(true);
  expect(assertGuestAlive).toThrow(expect.objectContaining({ code: 'RIFTY_PROCESS_EXIT' }));
});
