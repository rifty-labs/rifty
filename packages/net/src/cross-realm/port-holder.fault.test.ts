/**
 * [fault: observable-order] A client is told of a port in the turn of its `listen`: its question goes to
 * the browser on another pipe than the server's request for the lock and may be there first, once.
 */
import { afterAll, afterEach, expect, it, vi } from 'vitest';

const order = vi.hoisted(() => {
  const { locks } = navigator;
  const request = locks.request.bind(locks) as (...args: unknown[]) => Promise<unknown>;
  const late = new Map<string, () => void>();
  vi.stubGlobal('navigator', {
    locks: {
      async request(name: string, ...rest: unknown[]) {
        const asks = rest.length === 2 && Reflect.get(rest[0] as object, 'ifAvailable') === true;
        if (!asks) {
          if (!name.startsWith('rifty:realm:'))
            await new Promise<void>((resolve) => late.set(name, resolve));
          return request(name, ...rest);
        }
        const answer = await request(name, ...rest);
        late.get(name)?.();
        late.delete(name);
        return answer;
      },
    },
  });
  // The no-COI tier's mark on its realms.
  const tier = Symbol.for('rifty.runtime-js.sandbox-toolchain.v1');
  Object.defineProperty(globalThis, tier, { value: true, configurable: true });
  return { late, tier };
});

import { portAnswers } from '../http/exchange.ts';
import { type Handshake, openUpgrade } from '../http/open-upgrade.ts';
import { portChannelNameForPort } from '../ws/channel.ts';
import { holdChannel } from './realm-life.ts';
import '../http/upgrade-file.fixture.ts';

const held: (() => void)[] = [];
/** The locks of a server of another process: of its port, and of its upgrades. */
const listen = (port: number): void => {
  held.push(holdChannel(`rifty:port:${port}`), holdChannel(portChannelNameForPort(port)));
};
const upgrade = (port: number) =>
  openUpgrade(port, { address: '127.0.0.1', signal: new AbortController().signal } as Handshake);

afterEach(() => {
  for (const go of order.late.values()) go();
  order.late.clear();
  for (const release of held.splice(0)) release();
});
afterAll(() => {
  Reflect.deleteProperty(globalThis, order.tier);
  vi.unstubAllGlobals();
});

it('a socket finds the server', async () => {
  listen(6301);
  expect(await portAnswers(6301)).toBe(1);
});

it('a WebSocket finds the server, which no-COI cannot reach', async () => {
  listen(6302);
  await expect(upgrade(6302)).rejects.toMatchObject({ name: 'NotImplementedError' });
});

it('a port nobody has refuses both', async () => {
  expect(await portAnswers(6303)).toBe(0);
  await expect(upgrade(6303)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
});
