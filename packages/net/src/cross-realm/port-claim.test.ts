/** `listen`'s claim of a port (ADR-0731). Between processes: `tests/no-coi/no-coi-port-owner.spec.ts`. */
import { once } from 'node:events';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import net from '../net.ts';
import { exchangeName, portName, requestSiblingRealm, serveSiblingRealms } from './loopback.ts';
import {
  SILENT_OWNER_MS,
  claimPort,
  dropClaims,
  isPortClaimed,
  releasePort,
} from './port-claim.ts';
import { LAST_FRAMES_MS, holdPort, portHolder } from './realm-life.ts';

const PORT = 7301;
afterEach(() => releasePort(PORT));

type Timer = 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval';
/** A realm of its own, whose modules load where these timers stand still until a test moves them. */
const realmWith = async (...toFake: Timer[]) => {
  vi.useFakeTimers({ toFake });
  onTestFinished(() => void vi.useRealTimers());
  vi.resetModules();
  const loaded = {
    ...(await import('./loopback.ts')),
    ...(await import('./port-claim.ts')),
  };
  onTestFinished(() => loaded.releasePort(PORT));
  return loaded;
};
/** The claim's clock stands still until a test moves it. */
const stopClock = () => realmWith('setInterval', 'clearInterval');

const tell = (exchange: string, ...frames: object[]): void => {
  const channel = new BroadcastChannel(exchangeName(exchange));
  for (const frame of frames) channel.postMessage(frame);
  channel.close();
};
const post = (
  signal = new AbortController().signal,
  request = requestSiblingRealm,
): Promise<Response> =>
  request(
    PORT,
    {
      url: `http://localhost:${PORT}/`,
      method: 'POST',
      headers: [],
      body: new Response('all of it').body,
      signal,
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
  const realm = await stopClock();
  for (let i = 0; i < 3; i++) {
    expect(await realm.claimPort(PORT)).toBe(true);
    realm.releasePort(PORT);
  }
});

it('a port of an owner that answers is refused without the wait for a dead one', async () => {
  const realm = await stopClock();
  onTestFinished(serveSiblingRealms(PORT, () => new Response()));
  expect(await realm.claimPort(PORT)).toBe(false);
});

it('a port of an owner that computes is waited for: had as that one lets go, refused as it answers', async () => {
  const realm = await stopClock();
  const letGo = holdPort(PORT);
  const had = realm.claimPort(PORT);
  vi.advanceTimersByTime(SILENT_OWNER_MS - 50);
  letGo();
  expect(await had).toBe(true);
  realm.releasePort(PORT);

  onTestFinished(holdPort(PORT));
  const refused = realm.claimPort(PORT);
  vi.advanceTimersByTime(SILENT_OWNER_MS - 100);
  const owner = new BroadcastChannel(portName(PORT));
  onTestFinished(() => owner.close());
  owner.onmessage = ({ data }) => tell(data.probe, { type: 'unseen', sent: 0 });
  vi.advanceTimersByTime(50);
  expect(await refused).toBe(false);
});

it('an owner silent for 30 s is a living one: the claimant may be what it waits for', async () => {
  const realm = await stopClock();
  onTestFinished(holdPort(PORT));
  const outcome: boolean[] = [];
  const claim = realm.claimPort(PORT, undefined, (won) => outcome.push(won));
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  vi.advanceTimersByTime(29_950);
  await turn();
  expect(outcome).toEqual([]);
  vi.advanceTimersByTime(50);
  expect(await claim).toBe(false);
  expect(outcome).toEqual([false]);
});

it('a claim refused as its lock is granted is lost, and lets the lock go', async () => {
  const realm = await realmWith('setTimeout', 'setInterval', 'clearInterval');
  const owner = new BroadcastChannel(portName(PORT));
  onTestFinished(() => owner.close());
  const probed = new Promise<string>((resolve) => {
    owner.onmessage = ({ data }) => resolve(data.probe);
  });
  const claim = realm.claimPort(PORT);
  const answers = new BroadcastChannel(exchangeName(await probed));
  onTestFinished(() => answers.close());
  expect(await portHolder(PORT, false)).toBe(1);
  answers.postMessage({ type: 'unseen', sent: 1 });
  expect(await claim).toBe(false);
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
  const client = await realmWith('setTimeout', 'clearTimeout');
  const letGo = holdPort(PORT);
  const claim = claimPort(PORT);
  const { heard, first } = listener();
  const answer = post(undefined, client.requestSiblingRealm);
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

it.each([
  ['given up by its client meanwhile is not sent again', true, 1],
  ['asked for twice is sent again once', false, 2],
])('a request %s', async (_, aborts, times) => {
  const client = await realmWith('setTimeout', 'clearTimeout');
  const { heard, first } = listener();
  const gaveUp = new AbortController();
  onTestFinished(holdPort(PORT));
  const answer = post(gaveUp.signal, client.requestSiblingRealm).then(
    ({ status }) => status,
    (err) => err.message,
  );
  const id = await first;
  if (aborts) gaveUp.abort(new Error('timeout'));
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  tell(id, { type: 'again' }, { type: 'again' });
  while (vi.getTimerCount() === 0) await turn();
  for (let i = 0; i < 5; i++) await turn();
  vi.advanceTimersByTime(LAST_FRAMES_MS);
  // Behind whatever the client sent.
  const end = new BroadcastChannel(portName(PORT));
  end.postMessage({ requestId: 'end' });
  end.close();
  while (!heard.includes('end')) await turn();
  expect(heard).toHaveLength(times + 1);
  tell(id, { type: 'accept', realm: 'last' });
  tell(id, { type: 'head', status: 200, statusText: '', headers: [], body: false });
  expect(await answer).toBe(aborts ? 'timeout' : 200);
});

/** The connections asked for at the port, as its owner hears them. */
const knocks = () => {
  const channel = new BroadcastChannel(portName(PORT));
  onTestFinished(() => channel.close());
  const heard: string[] = [];
  const first = new Promise<string>((resolve) => {
    channel.onmessage = ({ data: { connection } }) => {
      if (connection === undefined) return;
      heard.push(connection);
      resolve(connection);
    };
  });
  return { heard, first };
};

it('a socket its last owner did not let in is let in by the next one, once, with what it wrote', async () => {
  const letGo = holdPort(PORT);
  const { heard, first } = knocks();
  const said: string[] = [];
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8').on('data', (text: string) => said.push(text));
    socket.end('the new owner');
  });
  onTestFinished(() => void server.close());
  server.listen(PORT);
  vi.resetModules();
  const other = (await import('../net.ts')).default;
  const socket = other.connect(PORT, '127.0.0.1');
  socket.write('all of it');
  const answer = once(socket.setEncoding('utf8') as never, 'data');
  await first;
  letGo();
  expect(await answer).toEqual(['the new owner']);
  await once(socket.end() as never, 'close');
  expect(said).toEqual(['all of it']);
  expect(heard).toHaveLength(2);
});

it('a socket its last owner let in knocks no more', async () => {
  const client = await realmWith('setTimeout', 'clearTimeout');
  expect(client).toBeDefined();
  onTestFinished(holdPort(PORT));
  const { heard, first } = knocks();
  const other = (await import('../net.ts')).default;
  const socket = other.connect(PORT, '127.0.0.1');
  onTestFinished(() => void socket.destroy());
  const connected = once(socket as never, 'connect');
  while (heard.length === 0) {
    vi.advanceTimersByTime(1);
    await new Promise((resolve) => setImmediate(resolve));
  }
  const id = await first;
  tell(id, { type: 'again' }, { accept: 'last' });
  let over = false;
  void connected.then(() => {
    over = true;
  });
  while (!over) await new Promise((resolve) => setImmediate(resolve));
  vi.advanceTimersByTime(LAST_FRAMES_MS * 2);
  tell(id, { type: 'unseen', sent: 1 });
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  expect(heard).toHaveLength(1);
});

it('a claim of an ended program lets the port go, granted or not', async () => {
  void claimPort(PORT);
  dropClaims(new Set());
  expect(isPortClaimed(PORT)).toBe(false);
  expect(await claimPort(PORT)).toBe(true);
});
