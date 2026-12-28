// `node:dgram` of a host with no UDP (`builtins/node-sockets/udp.ts`): what Node would do and rifty refuses by
// name. What equals Node: parity `dgram/`.
import { describe, expect, it } from 'vitest';
import { nodeSockets } from '../../src/builtins/node-sockets/index.ts';
import '../../src/index.ts';
import { dns } from '../../src/builtins/null-net-stubs.ts';

type Answer = (error: Error | null, ...rest: unknown[]) => void;
interface Socket {
  on(event: string, listener: (...args: never[]) => void): Socket;
  send(...args: unknown[]): void;
  bind(...args: unknown[]): Socket;
  connect(...args: unknown[]): void;
  close(done?: () => void): void;
  address(): { address: string; port: number };
  [method: string]: (...args: never[]) => unknown;
}
const dgram = nodeSockets().dgram() as {
  createSocket(type: string | object): Socket;
  _createSocketHandle(): void;
};
const refused = (feature: string) =>
  expect.objectContaining({ name: 'NotImplementedError', feature });
const answer = (run: (done: Answer) => void) =>
  new Promise<unknown[]>((resolve) => run((...args) => resolve(args)));
const failure = (socket: Socket) =>
  new Promise((resolve) => socket.on('error', resolve as () => void));

describe('dgram refuses by name what needs another party', () => {
  it.each([
    ['udp4', '10.1.2.3'],
    ['udp4', '255.255.255.255'],
    ['udp4', '224.0.0.251'],
    ['udp6', '2001:db8::1'],
    ['udp6', '::ffff:10.1.2.3'],
  ])('%s to %s: in the callback, else an error event', async (type, host) => {
    const socket = dgram.createSocket(type);
    expect(await answer((done) => socket.send('x', 8125, host, done))).toEqual([
      refused('dgram.Socket.send'),
    ]);
    expect(await answer((done) => socket.connect(8125, host, done))).toEqual([
      refused('dgram.Socket.connect'),
    ]);
    const failed = failure(socket);
    socket.send('x', 8125, host);
    expect(await failed).toEqual(refused('dgram.Socket.send'));
    socket.close();
  });

  it('a name to look up', async () => {
    const socket = dgram.createSocket('udp4');
    expect(await answer((done) => socket.send('x', 8125, 'metrics.example', done))).toEqual([
      refused("dns.lookup('metrics.example')"),
    ]);
    socket.close();
  });

  it.each([
    [5353],
    [0],
    [undefined],
    [null],
    [{ port: 5353, exclusive: true }],
    [{ port: 0, exclusive: true }],
    [{ exclusive: true, address: '127.0.0.1' }],
    [{ port: 5353, address: '127.0.0.1' }],
    [{ fd: 3 }],
  ])('bind(%j): no one can send to it', async (port) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const failed = failure(socket);
    const listening = () => expect.unreachable();
    expect(socket.bind(port, listening)).toBe(socket);
    expect(await failed).toEqual(refused('dgram.Socket.bind'));
    socket.close();
  });

  it('bind of a shared port; a datagram sent later still leaves', async () => {
    const socket = dgram.createSocket({ type: 'udp4', reusePort: true });
    const failed = failure(socket);
    socket.bind(0);
    expect(await failed).toEqual(refused('dgram.Socket.bind'));
    expect(await answer((done) => socket.send('x', 8125, done))).toEqual([null, 1]);
    socket.close();
  });

  it('bind with a callback alone: no one listens for the error, so it is told', async () => {
    const socket = dgram.createSocket('udp4');
    const told = new Promise((resolve) => process.once('uncaughtException', resolve));
    socket.bind(0, () => expect.unreachable());
    expect(await told).toEqual(refused('dgram.Socket.bind'));
    socket.close();
  });

  it.each([[0], [null], [{}], [{ port: 0 }], [{ port: 0, exclusive: true, address: '127.0.0.1' }]])(
    'bind(%j, null): a null is no callback',
    async (port) => {
      const socket = dgram.createSocket('udp4');
      const failed = failure(socket);
      socket.bind(port, null);
      expect(await failed).toEqual(refused('dgram.Socket.bind'));
      socket.close();
    },
  );

  it.each([[{}], [{ port: 0, exclusive: true }], [0]])(
    'a second bind(%j, null) throws and leaves the first one refused',
    async (again) => {
      const socket = dgram.createSocket('udp4');
      const failed = failure(socket);
      socket.bind({ port: 0, exclusive: true });
      expect(() => socket.bind(again, null)).toThrow('Socket is already bound');
      expect(await failed).toEqual(refused('dgram.Socket.bind'));
      socket.close();
    },
  );

  it('no port is left: as Linux', async () => {
    const all: Socket[] = [];
    for (let i = 0; i < 28232; i++) {
      const socket = dgram.createSocket('udp4');
      socket.send('x', 8125);
      all.push(socket);
    }
    const last = dgram.createSocket('udp4');
    const failed = failure(last);
    last.send('x', 8125);
    expect(await failed).toMatchObject({ code: 'EADDRINUSE', syscall: 'bind' });
    last.close();
    for (const socket of all) socket.close();
  });

  it('a port one of these sockets has', async () => {
    const receiver = dgram.createSocket('udp4');
    await answer((done) => receiver.send('x', 8125, done));
    const { port } = receiver.address();
    const sender = dgram.createSocket('udp4');
    expect(await answer((done) => sender.send('x', port, done))).toEqual([
      refused('dgram.Socket.send'),
    ]);
    await answer((done) => receiver.connect(8125, done));
    receiver.disconnect();
    expect(await answer((done) => sender.send('x', port, done))).toEqual([null, 1]);
    await answer((done) => receiver.send('x', 8125, done));
    const next = receiver.address().port;
    await answer((done) => receiver.close(() => done(null)));
    expect(await answer((done) => sender.send('x', next, done))).toEqual([null, 1]);
    expect(await answer((done) => sender.send('x', port, done))).toEqual([null, 1]);
    sender.close();
  });

  it('multicast, a bare handle', () => {
    const socket = dgram.createSocket('udp4') as unknown as Record<
      string,
      (...a: unknown[]) => void
    >;
    for (const [method, ...args] of [
      ['addMembership', '224.0.0.251'],
      ['dropMembership', '224.0.0.251'],
      ['addSourceSpecificMembership', '1.1.1.1', '232.1.1.1'],
      ['dropSourceSpecificMembership', '1.1.1.1', '232.1.1.1'],
      ['setMulticastInterface', '127.0.0.1'],
    ] as [string, ...unknown[]][])
      expect(() => socket[method]?.(...args)).toThrow(refused(`dgram.Socket.${method}`));
    expect(() => dgram._createSocketHandle()).toThrow(refused('dgram._createSocketHandle'));
  });
});

describe('dns with no one to ask', () => {
  it('a name of another machine, a name of an address', async () => {
    const service = refused("dns.lookupService('10.1.2.3')");
    expect(await answer((done) => dns.lookupService('10.1.2.3', 80, done))).toEqual([service]);
    await expect(dns.promises.lookupService('10.1.2.3', 80)).rejects.toEqual(service);
    expect(await answer((done) => dns.lookupService('::1', 80, done))).toEqual([
      null,
      'localhost',
      '80',
    ]);
    const name = refused("dns.reverse('127.0.0.1')");
    expect(await answer((done) => dns.reverse('127.0.0.1', done))).toEqual([name]);
    await expect(dns.promises.reverse('127.0.0.1')).rejects.toEqual(name);
  });
});
