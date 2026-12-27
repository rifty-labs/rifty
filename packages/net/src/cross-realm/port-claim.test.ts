/** `listen`'s claim of a port (ADR-0705). Between processes: `tests/no-coi/no-coi-port-owner.spec.ts`. */
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { portName, requestSiblingRealm, serveSiblingRealms } from './loopback.ts';
import { claimPort, dropClaims, isPortClaimed, releasePort } from './port-claim.ts';
import { PORT_LOCK_WAIT_MS, holdPort } from './realm-life.ts';

const PORT = 7301;
afterEach(() => releasePort(PORT));

/** The claim's clock stands still until a test moves it. */
const stopClock = (): void => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  onTestFinished(() => void vi.useRealTimers());
};

it('a free port is had without a wait, and again once it is given up', async () => {
  stopClock();
  for (let i = 0; i < 3; i++) {
    expect(await claimPort(PORT)).toBe(true);
    releasePort(PORT);
  }
});

it('a port of an owner that answers is refused without the wait for a dead one', async () => {
  stopClock();
  onTestFinished(serveSiblingRealms(PORT, () => new Response()));
  expect(await claimPort(PORT)).toBe(false);
});

it('a port of an owner that computes is refused, not before a dead one would have let go', async () => {
  stopClock();
  onTestFinished(holdPort(PORT));
  const claim = claimPort(PORT);
  vi.advanceTimersByTime(2_000);
  expect(isPortClaimed(PORT)).toBe(true);
  vi.advanceTimersByTime(PORT_LOCK_WAIT_MS - 2_000);
  expect(await claim).toBe(false);
});

it('a port is had as its silent owner lets go of it', async () => {
  stopClock();
  const letGo = holdPort(PORT);
  const claim = claimPort(PORT);
  vi.advanceTimersByTime(2_000);
  letGo();
  expect(await claim).toBe(true);
});

it('what reached the port since the claim is served once it is bound', async () => {
  const letGo = holdPort(PORT);
  const claim = claimPort(PORT);
  const heard = new BroadcastChannel(portName(PORT));
  onTestFinished(() => heard.close());
  const asked = new Promise<void>((resolve) => {
    heard.onmessage = ({ data }) => 'requestId' in data && resolve();
  });
  const answer = requestSiblingRealm(
    PORT,
    {
      url: `http://localhost:${PORT}/`,
      method: 'GET',
      headers: [],
      body: null,
      signal: new AbortController().signal,
    },
    60_000, // It never asks again.
    new Error('refused'),
  );
  await asked;
  letGo();
  expect(await claim).toBe(true);
  onTestFinished(serveSiblingRealms(PORT, () => new Response('served')));
  expect(await (await answer).text()).toBe('served');
});

it('a claim of an ended program lets the port go, granted or not', async () => {
  void claimPort(PORT);
  dropClaims(new Set());
  expect(isPortClaimed(PORT)).toBe(false);
  expect(await claimPort(PORT)).toBe(true);
});
