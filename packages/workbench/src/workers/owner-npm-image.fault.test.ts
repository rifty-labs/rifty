/**
 * A command that needs the npm image while an install runs, and ends before the image came; the
 * image's analysis table as a guest asks it (ADR-0684).
 */
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  DEFAULT_PAYLOAD_CAPACITY,
  SabRing,
  SyncRpcDispatcher,
  createSabRing,
  decodeReply,
  encodeRequest,
} from '@riftydev/kernel';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { npmImageTable } from '../../../../tools/publishing/npm-image-pin.mjs';
import { buildNpmImage } from '../../../../tools/publishing/npm-image.mjs';
import { NPM_ANALYSIS, NPM_MOUNT } from '../glue/npm-entry.ts';
import type { NpmImageMode } from '../glue/npm-image-mode.ts';
import { createProjectNpm, installProjectNpm } from './owner-npm-image.ts';

let server: Server;
let hung: number;
let asked: number;
/** What the server says, download by download; past the list it never answers. */
let answers: ('fails' | 'image')[];
beforeEach(async () => {
  hung = 0;
  asked = 0;
  answers = [];
  server = createServer((request, response) => {
    const answer = answers[asked++];
    if (answer === 'image') return void response.end(buildNpmImage());
    if (answer === 'fails') return void response.writeHead(500).end();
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
  const close = installProjectNpm(dispatcher, npm);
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

it('after a failed download the next command makes one for all that wait', async () => {
  answers = ['fails', 'image'];
  const npm = projectNpm();
  const prepare = () => npm.prepare(new AbortController().signal);
  const [failed, ...rest] = await Promise.allSettled([prepare(), prepare(), prepare()]);
  expect(failed.status).toBe('rejected');
  expect(rest.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
  expect(asked).toBe(2);
});

/** `npm.analysis` as a guest Worker asks it: one call over a ring of every guest Worker's size. */
async function askTable(dispatcher: SyncRpcDispatcher) {
  const { sab, ring } = createSabRing();
  const caller = SabRing.attach(sab, DEFAULT_PAYLOAD_CAPACITY);
  caller.writeRequest(encodeRequest({ method: NPM_ANALYSIS, payload: {} }));
  dispatcher.pumpOnce(ring);
  return decodeReply(await caller.waitReplyAsync(5_000));
}

it.each(['replace', 'fallback'] as NpmImageMode[])(
  '%s: a guest asks the table: none before the mount, the image’s line whole after it, no answer after close',
  async (mode) => {
    answers = ['image'];
    const npm = createProjectNpm({
      authority: new MemoryFsSync(),
      root: '/w/a/tree',
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/npm.bin`,
      registry: undefined,
      mode,
      serialize: (_signal, mount) => mount(),
      mirror: null,
    });
    const dispatcher = new SyncRpcDispatcher();
    const close = installProjectNpm(dispatcher, npm);
    expect(await askTable(dispatcher)).toEqual({ ok: true, value: new Uint8Array(0) });
    await npm.prepare(new AbortController().signal);
    expect(await askTable(dispatcher)).toEqual({ ok: true, value: npmImageTable() });
    // Project close: the method goes; a guest that asks gets an error and turns its lookup off.
    npm.close();
    close();
    expect(await askTable(dispatcher)).toMatchObject({ ok: false });
  },
  60_000,
);
