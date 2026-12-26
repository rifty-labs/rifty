/** A hosted child's poll of fd 0: the host answers, whatever its creator is doing. */
import type { StdinState } from '@riftydev/io';
import { expect, it } from 'vitest';
import { HostedInput, type InputToCreator, hostInput } from './hosted-input.ts';
import { SyncRpcDispatcher } from './ipc/sync-dispatch.ts';
import { borrowWorkerInput } from './worker-stdin-rpc.ts';
import type { WorkerInputSource } from './worker-stdin.ts';

/** `busy`: the creator's loop does not turn, what it is told waits. */
function hosted() {
  const child = {};
  const waiting: InputToCreator[] = [];
  const lane = { busy: false, polls: 0 };
  const creator: HostedInput = new HostedInput((frame) => host.accept(frame));
  const tell = (frame: InputToCreator): void => {
    if (frame.type === 'poll') lane.polls += 1;
    if (lane.busy) waiting.push(frame);
    else queueMicrotask(() => creator.accept(frame));
  };
  const host = hostInput(new SyncRpcDispatcher(), child, () => {}, tell);
  const free = (): void => {
    lane.busy = false;
    for (const frame of waiting.splice(0)) creator.accept(frame);
  };
  const fd = borrowWorkerInput(child);
  if (!fd) throw new Error('no input');
  return { creator, host, lane, free, ready: () => fd.ready() };
}

const holding = (state: StdinState | (() => Promise<StdinState>)): WorkerInputSource => ({
  read: async () => {
    throw new Error('a poll moved bytes');
  },
  ready: typeof state === 'string' ? () => state : state,
});

it('what the creator wrote answers while it is busy', () => {
  const { creator, lane, ready } = hosted();
  expect(ready()).toBe('none');
  creator.write(Uint8Array.of(1), () => {});
  lane.busy = true;
  expect(ready()).toBe('data');
  creator.end();
  expect(ready()).toBe('last');
  expect(lane.polls).toBe(0);
});

it("the creator's own fd 0 is asked and keeps its bytes; a file is known from the start", async () => {
  for (const state of ['none', 'data', 'last', 'end'] as const) {
    const { creator, ready } = hosted();
    creator.attach(holding(state), () => {});
    expect(await ready()).toBe(state);
  }
  const { creator, lane, ready } = hosted();
  creator.attach({ read: async () => null, file: true }, () => {});
  creator.end();
  lane.busy = true;
  expect(ready()).toBe('file');
});

it('one question at a time goes to a busy creator; its answer is everyone’s', async () => {
  const { creator, lane, free, ready } = hosted();
  creator.attach(holding('data'), () => {});
  lane.busy = true;
  const asked = [ready(), ready()];
  expect(lane.polls).toBe(1);
  free();
  expect(await Promise.all(asked)).toEqual(['data', 'data']);
  expect(await ready()).toBe('data');
  expect(lane.polls).toBe(2);
});

it('a source gone while it is asked: the pipe answers; a child gone: EBADF', async () => {
  const left = hosted();
  const detach = left.creator.attach(holding('data'), () => {});
  left.lane.busy = true;
  const asked = left.ready();
  detach();
  expect(await asked).toBe('none');

  const ended = hosted();
  ended.creator.attach(holding('data'), () => {});
  ended.lane.busy = true;
  const pending = ended.ready();
  ended.host.dispose();
  await expect(pending).rejects.toMatchObject({ code: 'EBADF' });
});

it('a source that fails says so', async () => {
  const { creator, ready } = hosted();
  creator.attach(
    holding(() => Promise.reject(new Error('x'))),
    () => {},
  );
  await expect(ready()).rejects.toThrow('source failed');
});
