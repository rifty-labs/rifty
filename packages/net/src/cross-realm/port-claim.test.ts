/** `listen`'s claim of a port (ADR-0731). Between processes: `tests/no-coi/no-coi-port-owner.spec.ts`. */
import { once } from 'node:events';
import { portBind } from '@riftydev/io';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import net from '../net.ts';
import { kAccept } from '../port-registrations.ts';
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
  const numbers: number[] = [];
  const first = new Promise<string>((resolve) => {
    channel.onmessage = ({ data: { connection, sent } }) => {
      if (connection === undefined) return;
      heard.push(connection);
      numbers.push(sent);
      resolve(connection);
    };
  });
  return { heard, numbers, first };
};

/** `node:net` of another process. */
const another = async (): Promise<typeof net> => {
  vi.resetModules();
  return (await import('../net.ts')).default;
};
/** Listens at the port, answers with its `name`; `said`: what each of its clients wrote. */
const serve = (from: typeof net, name: string, port = PORT) => {
  const said: string[] = [];
  const server = from.createServer((socket) => {
    const at = said.push('') - 1;
    socket.on('data', (bytes) => {
      said[at] += String(bytes);
    });
    socket.write(name);
  });
  onTestFinished(() => void server.close());
  server.listen(port);
  return { server, said };
};

it('a socket its last owner did not let in is let in by the next one, once, with what it wrote', async () => {
  const letGo = holdPort(PORT);
  const { heard, first } = knocks();
  const { said } = serve(net, 'the new owner');
  const socket = (await another()).connect(PORT, '127.0.0.1');
  socket.write('all ');
  socket.write('of it');
  const answer = once(socket as never, 'data');
  await first;
  letGo();
  expect(String(await answer)).toBe('the new owner');
  await once(socket.end() as never, 'close');
  expect(said).toEqual(['all of it']);
  expect(heard).toHaveLength(2);
});

it('a socket stays with the owner that let it in as the port goes to the next one', async () => {
  // The last owner computes: its lock is held here, what it does with a knock is done by hand.
  const letGo = holdPort(PORT);
  const last = serve(await another(), 'the last owner', PORT + 1);
  const { acceptOf, localServer } = await import('../port-registrations.ts');
  await (await import('./realm-life.ts')).holdRealm();
  await once(last.server as never, 'listening');
  const next = serve(net, 'the next owner'); // It hears the knock too, and waits.
  const channel = new BroadcastChannel(portName(PORT));
  onTestFinished(() => channel.close());
  let knocked = 0;
  let toldAgain!: () => void;
  const again = new Promise<void>((resolve) => {
    toldAgain = resolve;
  });
  channel.onmessage = ({ data: { connection, realm, from } }) => {
    if (connection === undefined) return;
    knocked++;
    const frames = new BroadcastChannel(exchangeName(connection));
    onTestFinished(() => frames.close());
    frames.onmessage = ({ data }) => data.type === 'again' && toldAgain();
    void acceptOf(localServer(PORT + 1)?.handler as never)?.(connection, realm, from, undefined);
  };
  const socket = (await another()).connect(PORT, '127.0.0.1');
  const told: string[] = [];
  socket.on('data', (bytes) => told.push(String(bytes)));
  socket.write('one ');
  await once(socket as never, 'data');
  letGo();
  await once(next.server as never, 'listening');
  await again;
  socket.write('two ');
  await once(socket.end('three') as never, 'end');
  expect({ last: last.said, next: next.said, told, knocked }).toEqual({
    last: ['one two three'],
    next: [],
    told: ['the last owner'],
    knocked: 1,
  });
});

/** For a channel's delivery. */
const turns = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

it('a server that closes as it lets a client in refuses no `listen` behind that one', async () => {
  const answers = new BroadcastChannel(exchangeName('listen'));
  onTestFinished(() => answers.close());
  const answer = new Promise((resolve) => {
    answers.onmessage = ({ data }) => resolve(data);
  });
  const channel = new BroadcastChannel(portName(PORT));
  onTestFinished(() => channel.close());
  const closed = new Promise<void>((resolve) => {
    const accept = async () => {
      channel.postMessage({ probe: 'listen', sent: 0 });
      await turns();
      close();
      resolve();
      return true;
    };
    const close = serveSiblingRealms(
      PORT,
      Object.assign(() => new Response(), { [kAccept]: accept }),
    );
  });
  const from = { address: '127.0.0.1', port: 50_000 };
  channel.postMessage({ connection: 'c', realm: 'r', from, early: false, bind: portBind(PORT) });
  await closed;
  await turns();
  tell('listen', { type: 'none' });
  expect(await answer).toEqual({ type: 'none' });
});

it('a socket its last owner let in knocks no more', async () => {
  await realmWith('setTimeout', 'clearTimeout');
  onTestFinished(holdPort(PORT));
  const { heard, numbers, first } = knocks();
  const other: typeof net = (await import('../net.ts')).default;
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
  tell(id, { type: 'unseen', sent: numbers[0] });
  await turns();
  expect(heard).toHaveLength(1);
});

it('a claim of an ended program lets the port go, granted or not', async () => {
  void claimPort(PORT);
  dropClaims(new Set());
  expect(isPortClaimed(PORT)).toBe(false);
  expect(await claimPort(PORT)).toBe(true);
});
