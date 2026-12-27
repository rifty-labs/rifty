/** `listen`'s claim of a port (ADR-0731). Between processes: `tests/no-coi/no-coi-port-owner.spec.ts`. */
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { exchangeName, portName, requestSiblingRealm, serveSiblingRealms } from './loopback.ts';
import { claimPort, dropClaims, isPortClaimed, releasePort } from './port-claim.ts';
import { LAST_FRAMES_MS, holdPort, portHolder } from './realm-life.ts';

const PORT = 7301;
afterEach(() => releasePort(PORT));

/** The claim's clock stands still until a test moves it. */
const stopClock = (): void => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  onTestFinished(() => void vi.useRealTimers());
};

const tell = (exchange: string, ...frames: object[]): void => {
  const channel = new BroadcastChannel(exchangeName(exchange));
  for (const frame of frames) channel.postMessage(frame);
  channel.close();
};
const post = (): Promise<Response> =>
  requestSiblingRealm(
    PORT,
    {
      url: `http://localhost:${PORT}/`,
      method: 'POST',
      headers: [],
      body: new Response('all of it').body,
      signal: new AbortController().signal,
    },
    60_000, // It never asks again.
    new Error('refused'),
  );
/** The requests to the port, as its owner hears them. */
const listener = () => {
  const channel = new BroadcastChannel(portName(PORT));
  onTestFinished(() => channel.close());
  const heard: string[] = [];
  const first = new Promise<string>((resolve) => {
    channel.onmessage = ({ data: { requestId } }) => {
      if (requestId === undefined) return;
      heard.push(requestId);
      resolve(requestId);
    };
  });
  return { heard, first };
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

it('a port of an owner that computes is waited for: had as that one lets go, refused as it answers', async () => {
  stopClock();
  const letGo = holdPort(PORT);
  const had = claimPort(PORT);
  vi.advanceTimersByTime(60_000);
  letGo();
  expect(await had).toBe(true);
  releasePort(PORT);

  onTestFinished(holdPort(PORT));
  const refused = claimPort(PORT);
  vi.advanceTimersByTime(60_000);
  expect(isPortClaimed(PORT)).toBe(true);
  const owner = new BroadcastChannel(portName(PORT));
  onTestFinished(() => owner.close());
  owner.onmessage = ({ data }) => tell(data.probe, { type: 'unseen', sent: 0 });
  vi.advanceTimersByTime(50);
  expect(await refused).toBe(false);
});

it('a claim refused as its lock is granted is lost, and lets the lock go', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearInterval'] });
  onTestFinished(() => void vi.useRealTimers());
  const owner = new BroadcastChannel(portName(PORT));
  onTestFinished(() => owner.close());
  const probed = new Promise<string>((resolve) => {
    owner.onmessage = ({ data }) => resolve(data.probe);
  });
  const claim = claimPort(PORT);
  const answers = new BroadcastChannel(exchangeName(await probed));
  onTestFinished(() => answers.close());
  expect(await portHolder(PORT, false)).toBe(1);
  answers.postMessage({ type: 'unseen', sent: 1 });
  expect(await claim).toBe(false);
  vi.useRealTimers();
  expect(await claimPort(PORT)).toBe(true);
});

it('a request its last owner did not accept is sent again, once, with its whole body', async () => {
  const letGo = holdPort(PORT);
  const claim = claimPort(PORT);
  const { heard, first } = listener();
  const answer = post();
  await first;
  letGo();
  expect(await claim).toBe(true);
  const ran: string[] = [];
  onTestFinished(
    serveSiblingRealms(PORT, async (request) => {
      ran.push(await request.text());
      return new Response('the new owner');
    }),
  );
  expect(await (await answer).text()).toBe('the new owner');
  expect(ran).toEqual(['all of it']);
  expect(heard).toHaveLength(2);
});

it.each([
  ['first', ['accept', 'again']],
  ['last', ['again', 'accept']],
])('a request its last owner accepted is not run again: `accept` heard %s', async (_, order) => {
  const letGo = holdPort(PORT);
  const claim = claimPort(PORT);
  const { heard, first } = listener();
  const answer = post();
  const id = await first;
  const exchange = new BroadcastChannel(exchangeName(id));
  onTestFinished(() => exchange.close());
  const said = (type: string) =>
    new Promise<void>((resolve) => {
      exchange.addEventListener('message', ({ data }) => data.type === type && resolve());
    });
  let ran = 0;
  letGo();
  expect(await claim).toBe(true);
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  onTestFinished(() => void vi.useRealTimers());
  for (const step of order) {
    // The client sends the body once it is accepted.
    const done = said(step === 'accept' ? 'chunk' : 'again');
    if (step === 'accept') tell(id, { type: 'accept', realm: 'last' });
    else onTestFinished(serveSiblingRealms(PORT, () => new Response(`${++ran}`)));
    await done;
    if (step === 'accept') continue;
    while (vi.getTimerCount() === 0) await new Promise((resolve) => setImmediate(resolve));
    vi.advanceTimersByTime(LAST_FRAMES_MS - 1);
  }
  vi.advanceTimersByTime(500); // It computes on, and answers.
  tell(id, { type: 'head', status: 200, statusText: '', headers: [], body: false });
  expect((await answer).status).toBe(200);
  expect(heard).toHaveLength(1);
  expect(ran).toBe(0);
});

it('a claim of an ended program lets the port go, granted or not', async () => {
  void claimPort(PORT);
  dropClaims(new Set());
  expect(isPortClaimed(PORT)).toBe(false);
  expect(await claimPort(PORT)).toBe(true);
});
