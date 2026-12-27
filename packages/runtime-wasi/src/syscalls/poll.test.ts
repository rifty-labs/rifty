import { afterEach, describe, expect, it, vi } from 'vitest';
import { setupFdCtx } from './fd-test-fixture.ts';
import { pollOneoff } from './poll.ts';
import {
  CLOCKID_MONOTONIC,
  CLOCKID_PROCESS_CPUTIME_ID,
  CLOCKID_REALTIME,
  E_BADF,
  E_INVAL,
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

  it('counts the gap after poll entry only once', () => {
    const now = performance.now.bind(performance);
    const until = now() + 15;
    const reading = vi.spyOn(performance, 'now').mockReturnValueOnce(now() - 8);
    try {
      const answer = poll({ clock: CLOCKID_MONOTONIC, until: ns(until) });
      expect(now()).toBeGreaterThanOrEqual(until - 1);
      expect(answer.events).toEqual([{ userdata: 1, errno: 0 }]);
    } finally {
      reading.mockRestore();
    }
  });

  it.each([CLOCKID_REALTIME, CLOCKID_MONOTONIC])('the nearer clock wins (id %i)', (id) => {
    const realtime = (ms: number) => ({ clock: CLOCKID_REALTIME, until: ns(Date.now() + ms) });
    const monotonic = (ms: number) => ({
      clock: CLOCKID_MONOTONIC,
      until: ns(performance.now() + ms),
    });
    const near = id === CLOCKID_REALTIME ? realtime(5) : monotonic(5);
    const far = id === CLOCKID_REALTIME ? monotonic(1000) : realtime(1000);
    expect(poll(far, near).events).toEqual([{ userdata: 2, errno: 0 }]);
    expect(poll(near, far).events).toEqual([{ userdata: 1, errno: 0 }]);
  });

  it('a time already past is due', () => {
    expect(poll({ clock: CLOCKID_REALTIME, until: ns(Date.now() - 1000) }).events).toEqual([
      { userdata: 1, errno: 0 },
    ]);
  });

  it('a deadline of now is due even beside a ready fd', () => {
    const until = BigInt(Date.now()) * 1_000_000n;
    const answer = poll({ clock: CLOCKID_REALTIME, until }, { fd: 1, type: 2 });
    expect(answer.events).toEqual([{ userdata: 1, errno: 0 }]);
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

describe.each(['relative', 'monotonic', 'realtime'])(
  'poll_oneoff: %s clock beside stdin',
  (kind) => {
    afterEach(() => vi.useRealTimers());

    function besideStdin(first: 'clock' | 'stdin', ms: number, state: 'data' | 'none') {
      vi.useFakeTimers({ toFake: ['performance', 'Date'], now: 1000 });
      vi.advanceTimersByTime(50);
      const asked: number[] = [];
      const wait = (timeout: number) => {
        asked.push(timeout);
        vi.advanceTimersByTime(30);
        return state;
      };
      const { ctx, memory } = setupFdCtx({ stdio: { wait } });
      const view = new DataView(memory.buffer);
      const at = first === 'clock' ? 0 : 48;
      const start = kind === 'relative' ? 0 : kind === 'realtime' ? Date.now() : performance.now();
      view.setUint32(at + 16, kind === 'monotonic' ? CLOCKID_MONOTONIC : CLOCKID_REALTIME, true);
      view.setBigUint64(at + 24, ns(start + ms), true);
      view.setUint16(at + 40, kind === 'relative' ? 0 : 1, true);
      view.setUint8((first === 'stdin' ? 0 : 48) + 8, 1);
      expect(pollOneoff(ctx, 0, 4096, 2, 8192)).toBe(E_SUCCESS);
      expect(view.getUint32(8192, true)).toBe(1);
      return { asked, event: view.getUint8(4096 + 10) };
    }

    it('counts stdin query time once', () => {
      expect(besideStdin('stdin', 100, 'none')).toEqual({ asked: [0, 70], event: 0 });
    });

    it('keeps ready stdin when the clock expires during the query', () => {
      expect(besideStdin('clock', 5, 'data')).toEqual({ asked: [0], event: 1 });
    });

    it('reports expiry without waiting again on idle stdin', () => {
      expect(besideStdin('clock', 5, 'none')).toEqual({ asked: [0], event: 0 });
    });

    it('reports an already due clock alone', () => {
      expect(besideStdin('clock', 0, 'data')).toEqual({ asked: [0], event: 0 });
    });

    it('checks whether the deadline is due when reading the subscription after stdin', () => {
      expect(besideStdin('stdin', 5, 'data')).toEqual({
        asked: [0],
        event: kind === 'relative' ? 1 : 0,
      });
    });
  },
);

// Every Go wasip1 program sets it on fd 0-2 at start, tsc 7 too (`syscall/fs_wasip1.go`). As Node, yes;
// a read still waits (compat: Polling stdin).
it('fd_fdstat_set_flags accepts O_NONBLOCK on stdin and reports it', () => {
  const { memory, ns } = setupFdCtx();
  expect(ns.fd_fdstat_set_flags(0, FDFLAGS_NONBLOCK)).toBe(E_SUCCESS);
  expect(ns.fd_fdstat_get(0, 100)).toBe(E_SUCCESS);
  expect(new DataView(memory.buffer).getUint16(102, true)).toBe(FDFLAGS_NONBLOCK);
});
