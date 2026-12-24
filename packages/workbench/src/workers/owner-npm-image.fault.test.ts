/** A command that needs the npm image and ends before it came: the package queue is free again. */
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SyncRpcDispatcher, createSabRing, encodeRequest } from '@riftydev/kernel';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NPM_MOUNT } from '../glue/npm-entry.ts';
import { createProjectNpm, installNpmMount } from './owner-npm-image.ts';

let server: Server;
let hung: number;
beforeEach(async () => {
  hung = 0;
  // Never answers: a download that hangs.
  server = createServer((request) => {
    hung++;
    request.on('close', () => hung--);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function open() {
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = (work: () => Promise<void>) => {
    queue = queue.then(work, work);
    return queue;
  };
  const npm = createProjectNpm({
    authority: new MemoryFsSync(),
    root: '/w/a/tree',
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/npm.bin`,
    registry: undefined,
    mode: 'fallback',
    serialize: (_signal, mount) => enqueue(mount),
    mirror: null,
  });
  const dispatcher = new SyncRpcDispatcher();
  const close = installNpmMount(dispatcher, npm);
  const { ring } = createSabRing();
  dispatcher.attach(ring);
  ring.writeRequest(encodeRequest({ method: NPM_MOUNT, payload: {} }));
  return {
    /** The next package operation got its turn. */
    next: () =>
      enqueue(async () => {}).then(
        () => 'ran',
        () => 'ran',
      ),
    exit: () => dispatcher.detach(ring),
    close,
  };
}

it.each(['exit', 'close'] as const)('%s ends the download', async (end) => {
  const project = open();
  await vi.waitFor(() => expect(hung).toBe(1));
  const next = project.next();
  project[end]();
  expect(await next).toBe('ran');
  await vi.waitFor(() => expect(hung).toBe(0));
  project.exit();
});
