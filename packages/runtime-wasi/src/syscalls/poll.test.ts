import { afterEach, describe, expect, it, vi } from 'vitest';
import { setupFdCtx } from './fd-test-fixture.ts';
import { pollOneoff } from './poll.ts';
import {
  CLOCKID_MONOTONIC,
  CLOCKID_PROCESS_CPUTIME_ID,
  CLOCKID_REALTIME,
  E_BADF,
  E_INVAL,
  E_NOSYS,
  E_SUCCESS,
  FDFLAGS_NONBLOCK,
} from './shared.ts';

/** preview1 where `node:wasi` hangs or answers garbage; the rest is parity `wasi/poll-oneoff*`. */
interface Subscription {
  readonly fd?: number;
  readonly type?: 1 | 2;
  readonly clock?: number;
  readonly until?: bigint;
}

function poll(...subscriptions: Subscription[]) {
  const { ctx, memory } = setupFdCtx();
  const view = new DataView(memory.buffer);
  subscriptions.forEach(({ fd, type, clock, until }, i) => {
    const at = i * 48;
    view.setBigUint64(at, BigInt(i + 1), true);
    view.setUint8(at + 8, type ?? 0);
    view.setUint32(at + 16, fd ?? clock ?? 0, true);
    if (until !== undefined) {
      view.setBigUint64(at + 24, until, true);
      view.setUint16(at + 40, 1, true);
    }
  });
  const errno = pollOneoff(ctx, 0, 4096, subscriptions.length, 8192);
  const count = errno === E_SUCCESS ? view.getUint32(8192, true) : 0;
  const events = Array.from({ length: count }, (_, i) => ({
    userdata: Number(view.getBigUint64(4096 + i * 32, true)),
    errno: view.getUint16(4104 + i * 32, true),
  }));
  return { errno, events };
}

const ns = (ms: number) => BigInt(Math.floor(ms * 1e6));

describe('poll_oneoff: absolute timeouts', () => {
  afterEach(() => vi.useRealTimers());

  it('waits until the time, not for it', () => {
    const until = performance.now() + 15;
    const answer = poll({ clock: CLOCKID_MONOTONIC, until: ns(until) });
    expect(performance.now()).toBeGreaterThanOrEqual(until - 1);
    expect(answer).toEqual({ errno: E_SUCCESS, events: [{ userdata: 1, errno: 0 }] });
  });

  it('a time already past is due', () => {
    expect(poll({ clock: CLOCKID_REALTIME, until: ns(Date.now() - 1000) }).events).toEqual([
      { userdata: 1, errno: 0 },
    ]);
  });

  it('a CPU clock has no reading to wait for', () => {
    expect(poll({ clock: CLOCKID_PROCESS_CPUTIME_ID, until: 1n }).errno).toBe(E_INVAL);
  });
});

describe('poll_oneoff: fds', () => {
  it('an unknown fd is its own EBADF event, beside the ready ones', () => {
    expect(poll({ fd: 77, type: 1 }, { fd: 1, type: 2 })).toEqual({
      errno: E_SUCCESS,
      events: [
        { userdata: 1, errno: E_BADF },
        { userdata: 2, errno: 0 },
      ],
    });
  });

  it('refuses a wait nothing can end', () => {
    expect(poll({ fd: 1, type: 1 }).errno).toBe(E_BADF);
  });
});

describe('poll_oneoff: a clock beside stdin', () => {
  afterEach(() => vi.useRealTimers());

  it('runs from the start of the poll: asking whoever holds stdin takes from it', () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const asked: number[] = [];
    const wait = (ms: number) => {
      asked.push(ms);
      vi.advanceTimersByTime(30);
      return 'none' as const;
    };
    const { ctx, memory } = setupFdCtx({ stdio: { wait } });
    const view = new DataView(memory.buffer);
    view.setUint8(8, 1);
    view.setBigUint64(48 + 24, 100_000_000n, true);
    expect(pollOneoff(ctx, 0, 4096, 2, 8192)).toBe(E_SUCCESS);
    expect(asked).toEqual([0, 70]);
  });
});

// Node's guest makes the host's fd 0 (non-)blocking; rifty's is non-blocking after a poll, nothing else.
describe('fd_fdstat_set_flags on stdin', () => {
  it('names O_NONBLOCK it cannot change, before and after a poll', () => {
    const { ctx, memory, ns } = setupFdCtx({ stdio: { wait: () => 'data' } });
    expect(ns.fd_fdstat_set_flags(0, 0)).toBe(E_SUCCESS);
    expect(ns.fd_fdstat_set_flags(0, FDFLAGS_NONBLOCK)).toBe(E_NOSYS);
    new DataView(memory.buffer).setUint8(8, 1);
    expect(pollOneoff(ctx, 0, 4096, 1, 8192)).toBe(E_SUCCESS);
    ns.fd_fdstat_get(0, 100);
    expect(new DataView(memory.buffer).getUint16(102, true)).toBe(FDFLAGS_NONBLOCK);
    expect(ns.fd_fdstat_set_flags(0, FDFLAGS_NONBLOCK)).toBe(E_SUCCESS);
    expect(ns.fd_fdstat_set_flags(0, 0)).toBe(E_NOSYS);
  });
});
