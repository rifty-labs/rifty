/** A command that needs the npm image while an install runs, and ends before the image came. */
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SyncRpcDispatcher, createSabRing, encodeRequest } from '@riftydev/kernel';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NPM_MOUNT } from './npm-process.ts';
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

const projectNpm = () =>
  createProjectNpm({
    authority: new MemoryFsSync(),
    root: '/w/a/tree',
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/npm.bin`,
    registry: undefined,
    mode: 'fallback',
    // An install has the package queue, and does not end.
    serialize: () => new Promise(() => {}),
    mirror: null,
  });

function open() {
  const npm = projectNpm();
  const dispatcher = new SyncRpcDispatcher();
  const close = installNpmMount(dispatcher, npm);
  const { ring } = createSabRing();
  dispatcher.attach(ring);
  ring.writeRequest(encodeRequest({ method: NPM_MOUNT, payload: {} }));
  return {
    exit: () => dispatcher.detach(ring),
    close,
  };
}

it.each(['exit', 'close'] as const)('%s ends the download', async (end) => {
  const project = open();
  await vi.waitFor(() => expect(hung).toBe(1));
  project[end]();
  await vi.waitFor(() => expect(hung).toBe(0));
  project.exit();
});

it('two first commands share one download, and the one that waits can end alone', async () => {
  const npm = projectNpm();
  const [first, second] = [new AbortController(), new AbortController()];
  const downloads = npm.prepare(first.signal);
  const waits = npm.prepare(second.signal);
  await vi.waitFor(() => expect(hung).toBe(1));
  second.abort(new Error('second ended'));
  await expect(waits).rejects.toThrow('second ended');
  expect(hung).toBe(1);
  first.abort(new Error('first ended'));
  await expect(downloads).rejects.toThrow('first ended');
  await vi.waitFor(() => expect(hung).toBe(0));
});
