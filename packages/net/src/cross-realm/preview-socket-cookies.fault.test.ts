/** A page's socket waits for its host, which adds the cookies: what if one of them is slow or gone. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createServer } from '../http/server.ts';
import type { WebSocketBridgeFrame, WebSocketUpgradeSocket } from '../http/upgrade-socket.ts';
import { portChannelNameForPort } from '../ws/channel.ts';
import { PreviewCookies } from './preview-cookies.ts';
import { passSockets } from './preview-socket-cookies.ts';

const PORT = 19_350;
const name = portChannelNameForPort(PORT);
const cleanups: (() => void)[] = [];
let upgrades: (string | undefined)[] = [];
let marks = 0;
let live = 0;
let upgraded = 'takes';
let answers: WebSocketBridgeFrame[] = [];
let page: BroadcastChannel;
let server: ReturnType<typeof createServer>;

beforeEach(async () => {
  upgrades = [];
  answers = [];
  live = 0;
  upgraded = 'takes';
  server = createServer();
  server.on('upgrade', (request, peer) => {
    const socket = peer as WebSocketUpgradeSocket;
    const { url, headers } = request as {
      url: string;
      headers: Record<string, string | undefined>;
    };
    if (url === '/mark') {
      marks++;
      return void socket.destroy();
    }
    upgrades.push(headers.cookie);
    live++;
    socket.on('close', () => live--);
    socket.on('end', () => socket.end());
    socket.resume();
    if (upgraded === 'refuses') socket.end('HTTP/1.1 401 No\r\nConnection: close\r\n\r\n');
    if (upgraded === 'drops') socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(PORT, resolve));
  page = new BroadcastChannel(name);
  page.onmessage = ({ data }) => void answers.push(data);
  cleanups.push(
    () => page.close(),
    () => server.close(),
  );
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const open = (cid: string, path = '/') =>
  page.postMessage({
    type: 'open',
    cid,
    url: `ws://localhost:${PORT}${path}`,
    headers: ['Origin', `http://localhost:${PORT}`],
  });
const probe = (cid: string) => page.postMessage({ type: 'probe', cid });
const leave = (cid: string) => page.postMessage({ type: 'close', cid, from: 'client', code: 1006 });
const refusals = () =>
  answers
    .filter(({ type, cid }) => type === 'close' && !cid.startsWith('mark'))
    .map(({ cid }) => cid);
const passed = (cid: string, path = '/') =>
  page.postMessage({
    type: 'open',
    cid,
    url: `ws://localhost:${PORT}${path}`,
    headers: [],
    passed: true,
  });
/** The server has heard what was posted so far: a channel delivers in the order of posting. */
const heard = async () => {
  const before = marks;
  passed(`mark${before}`, '/mark');
  await vi.waitFor(() => expect(marks).toBe(before + 1));
};

it('no host yet: the server neither takes the socket nor refuses it', async () => {
  open('early');
  probe('early');
  await heard();
  expect([upgrades, refusals()]).toEqual([[], []]);
  // It comes, and calls the pages, before their next `probe`; one was on its way.
  cleanups.push(passSockets(PORT, new PreviewCookies()));
  probe('early');
  await vi.waitFor(() => expect(answers.at(-1)?.type).toBe('host'));
  open('early');
  await vi.waitFor(() => expect(upgrades).toEqual([undefined]));
  expect(refusals()).toEqual([]);
});

it('a server without `upgrade` refuses the page that asks', async () => {
  server.removeAllListeners('upgrade');
  cleanups.push(passSockets(PORT, new PreviewCookies()));
  open('nobody');
  probe('nobody');
  await vi.waitFor(() => expect(refusals()).toEqual(['nobody']));
});

it('a refusal with a long body in one piece: a 401 keeps its cookies, a 403 none', async () => {
  const cookies = new PreviewCookies();
  cleanups.push(passSockets(PORT, cookies));
  const peer = new BroadcastChannel(name);
  cleanups.push(() => peer.close());
  const body = 'x'.repeat(300_000);
  for (const status of [403, 401]) {
    open(`${status}`);
    const head = `HTTP/1.1 ${status} No\r\nSet-Cookie: of${status}=1\r\nset-cookie: b=\u00e9\r\n\r\n`;
    await vi.waitFor(() => expect(upgrades).toHaveLength(status === 403 ? 1 : 2));
    peer.postMessage({
      type: 'reply',
      cid: `${status}`,
      data: Buffer.from(head + body, 'latin1'),
    });
  }
  await vi.waitFor(() => expect(cookies.get('/')).toBe('of401=1; b=\u00e9'));
});

it('a page that leaves before its host passed the `open` on leaves no socket behind', async () => {
  const cookies = new PreviewCookies();
  cookies.set('b=2; Path=/deep', '/');
  cleanups.push(passSockets(PORT, cookies));
  open('left', '/deep/socket?x=/');
  leave('left');
  await vi.waitFor(() => expect(upgrades).toEqual(['b=2']));
  await vi.waitFor(() => expect(live).toBe(0));
  open('other', '/other?/deep');
  await vi.waitFor(() => expect(upgrades).toEqual(['b=2', undefined]));
  leave('other');
  await vi.waitFor(() => expect(live).toBe(0));
});

it.each(['takes', 'refuses', 'drops'])(
  'two hosts of one port: a server that %s a socket hears it once',
  async (does) => {
    upgraded = does;
    for (const line of ['host=1', 'host=2']) {
      const cookies = new PreviewCookies();
      cookies.set(line, '/');
      cleanups.push(passSockets(PORT, cookies));
    }
    for (const cid of ['a', 'b', 'c']) open(cid);
    // Each host passed each.
    await vi.waitFor(() => expect(answers.filter((frame) => frame.passed)).toHaveLength(6));
    await heard();
    expect(upgrades).toHaveLength(3);
    // The page of another tab may hear it late.
    passed('a');
    await heard();
    expect(upgrades).toHaveLength(3);
  },
);

it('a 401 that comes byte by byte keeps its cookies', async () => {
  const cookies = new PreviewCookies();
  cleanups.push(passSockets(PORT, cookies));
  const peer = new BroadcastChannel(name);
  cleanups.push(() => peer.close());
  open('slow');
  await vi.waitFor(() => expect(upgrades).toHaveLength(1));
  for (const byte of Buffer.from('HTTP/1.1 401 No\r\nSet-Cookie: a=1\r\n\r\nmore'))
    peer.postMessage({ type: 'reply', cid: 'slow', data: new Uint8Array([byte]) });
  await vi.waitFor(() => expect(cookies.get('/')).toBe('a=1'));
});

it('a handshake answered after its bridge was mounted again keeps its cookies', async () => {
  const cookies = new PreviewCookies();
  const first = passSockets(PORT, cookies);
  const peer = new BroadcastChannel(name);
  cleanups.push(() => peer.close());
  open('late');
  await vi.waitFor(() => expect(upgrades).toHaveLength(1));
  first();
  cleanups.push(passSockets(PORT, cookies));
  const data = 'HTTP/1.1 101 Switching Protocols\r\nSet-Cookie: a=1\r\n';
  peer.postMessage({ type: 'open-ack', cid: 'late', data });
  await vi.waitFor(() => expect(cookies.get('/')).toBe('a=1'));
});

it('127.0.0.1 has none of the cookies of localhost, and gives it none', async () => {
  const cookies = new PreviewCookies();
  cookies.set('a=1', '/');
  cleanups.push(passSockets(PORT, cookies));
  const peer = new BroadcastChannel(name);
  cleanups.push(() => peer.close());
  page.postMessage({ type: 'open', cid: 'ip', url: `ws://127.0.0.1:${PORT}/`, headers: [] });
  await vi.waitFor(() => expect(upgrades).toEqual([undefined]));
  peer.postMessage({
    type: 'open-ack',
    cid: 'ip',
    data: 'HTTP/1.1 101 S\r\nSet-Cookie: b=2\r\n',
  });
  open('own');
  await vi.waitFor(() => expect(upgrades).toEqual([undefined, 'a=1']));
  peer.postMessage({
    type: 'open-ack',
    cid: 'own',
    data: 'HTTP/1.1 101 S\r\nSet-Cookie: c=3\r\n',
  });
  await vi.waitFor(() => expect(cookies.get('/')).toBe('a=1; c=3'));
  leave('own');
  leave('ip');
  page.postMessage({ type: 'open', cid: 'gone', url: `ws://127.0.0.1:${PORT}/`, headers: [] });
  leave('gone');
  await vi.waitFor(() => expect(upgrades).toHaveLength(3));
  await vi.waitFor(() => expect(live).toBe(0));
});

/** The host has passed on what was posted so far, and the server heard it. */
const hosted = async (cid: string, type: 'open' | 'probe') => {
  const ofIt = () => answers.filter((f) => f.passed && f.cid === cid && f.type === type).length;
  const before = ofIt();
  (type === 'open' ? open : probe)(cid);
  await vi.waitFor(() => expect(ofIt()).toBe(before + 1));
  await heard();
};
/** What the page script does at a `probe` nobody has answered: at `host` it opens again. */
const ask = async (cid: string) => {
  const from = answers.length;
  probe(cid);
  await vi.waitFor(() => expect(answers.slice(from)).toContainEqual({ type: 'host', cid }));
  await hosted(cid, 'open');
};

it('a host that missed the `open` asks for it at the `probe`', async () => {
  const cookies = new PreviewCookies();
  cookies.set('a=1', '/');
  // Not mounted yet: it hears nothing, as in a pause.
  open('missed');
  await heard();
  cleanups.push(passSockets(PORT, cookies));
  await vi.waitFor(() => expect(answers).toContainEqual({ type: 'host', cid: '' }));
  await ask('missed');
  expect([upgrades, refusals()]).toEqual([['a=1'], []]);
});

it.each(['refuses', 'drops'])(
  'a socket the server %s is not opened again by a late `probe`',
  async (does) => {
    upgraded = does;
    cleanups.push(passSockets(PORT, new PreviewCookies()));
    open('over');
    await vi.waitFor(() => expect(refusals()).toEqual(['over']));
    await ask('over');
    expect([upgrades, live]).toEqual([[undefined], 0]);
    // The page that missed the refusal hears one.
    probe('over');
    await vi.waitFor(() => expect(refusals()).toEqual(['over', 'over']));
  },
);

it('a host mounted again gives the cookies it has now, to one connection', async () => {
  const before = new PreviewCookies();
  before.set('a=1', '/');
  const stop = passSockets(PORT, before);
  open('taken');
  await vi.waitFor(() => expect(upgrades).toEqual(['a=1']));
  stop();
  open('waits');
  await heard();
  const now = new PreviewCookies();
  now.set('a=2', '/');
  cleanups.push(passSockets(PORT, now));
  await vi.waitFor(() => expect(answers.filter(({ type }) => type === 'host')).toHaveLength(2));
  await ask('waits');
  // Its answer is still on the way: the server has it, and neither opens nor refuses it.
  await ask('taken');
  await hosted('taken', 'probe');
  expect([upgrades, live, refusals()]).toEqual([['a=1', 'a=2'], 2, []]);
});

it('two hosts that know a socket each pass its `probe` on once, and call no other page', async () => {
  for (let host = 0; host < 2; host++) cleanups.push(passSockets(PORT, new PreviewCookies()));
  open('known');
  const count = (kind: string) => answers.filter(({ type }) => type === kind).length;
  await vi.waitFor(() => expect(count('open')).toBe(2));
  const hosts = count('host');
  probe('known');
  await vi.waitFor(() => expect(count('probe')).toBeGreaterThanOrEqual(2));
  // An answer to an answer would come in these turns.
  for (let turn = 0; turn < 3; turn++) await heard();
  expect([count('probe'), count('host') - hosts, refusals()]).toEqual([2, 0, []]);
});
