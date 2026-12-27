/**
 * `poll_oneoff`: wait for clocks and fds. Oracle: Node's `node:wasi` (uvwasi), parity
 * `wasi/poll-*`: every ready fd is reported, in subscription order; with none ready, only the
 * earliest clock; a relative 0 is reported alone (uvwasi: any clock with under 1 ms left), a past
 * absolute deadline yields to ready fds; a regular file is `EPERM` (epoll refuses it), a directory
 * `ENOTCAPABLE`; `nbytes` is 0.
 *
 * preview1 where Node 24.16.0 has no usable answer: absolute deadlines use the selected clock
 * (uvwasi waits on REALTIME even for MONOTONIC and hangs on past deadlines when no fd is ready), an unknown fd
 * is its own `EBADF` event (uvwasi: an event with no userdata).
 */
import { type StdinState, sleepSync } from '@riftydev/io';
import {
  CLOCKID_MONOTONIC,
  CLOCKID_REALTIME,
  E_BADF,
  E_INVAL,
  E_NOTCAPABLE,
  E_PERM,
  E_SUCCESS,
  type FileDescriptor,
  RIGHTS_POLL_FD_READWRITE,
  type WasiCtx,
  clockNow,
  hasRight,
} from './shared.ts';

/** witx `subscription`: userdata@0 tag@8, then clock {id@16 timeout@24 flags@40} or fd@16. */
const SUBSCRIPTION_SIZE = 48;
/** witx `event`: userdata@0 errno@8 type@10 nbytes@16 flags@24. */
const EVENT_SIZE = 32;
const EVENTTYPE_CLOCK = 0;
const EVENTTYPE_FD_READ = 1;
const EVENTTYPE_FD_WRITE = 2;
const SUBCLOCKFLAGS_ABSTIME = 1;
const EVENTRWFLAGS_HANGUP = 1;

interface PollEvent {
  readonly userdata: bigint;
  readonly type: number;
  readonly errno?: number;
  readonly flags?: number;
}

/** Would a guest read of stdin answer now? Waits up to `ms`. */
function waitStdin(ctx: WasiCtx, entry: FileDescriptor, ms: number): StdinState {
  if ((entry.data?.length ?? 0) > (entry.cursor ?? 0)) return 'data';
  if (ctx.stdio.wait) return ctx.stdio.wait(ms);
  const next = ctx.stdio.read(64 * 1024);
  if (typeof next === 'number' || next.length === 0) return 'end';
  entry.data = next;
  entry.cursor = 0;
  return 'data';
}

const readable = (event: PollEvent, state: StdinState): PollEvent => ({
  ...event,
  flags: state === 'end' || state === 'last' ? EVENTRWFLAGS_HANGUP : 0,
});

export function pollOneoff(
  ctx: WasiCtx,
  subscriptions: number,
  events: number,
  count: number,
  eventCount: number,
): number {
  if (count === 0) return E_INVAL;
  // In this order a pause between the readings can only wake late.
  const realtime = clockNow(CLOCKID_REALTIME)!;
  const started = clockNow(CLOCKID_MONOTONIC)!;
  const input = ctx.view();
  const ready: (PollEvent | undefined)[] = [];
  const stdinReads: PollEvent[] = [];
  let stdin: FileDescriptor | undefined;
  let clock: { readonly event: PollEvent; readonly deadline: bigint } | undefined;
  let zero: PollEvent | undefined;
  for (let i = 0; i < count; i++) {
    const at = subscriptions + i * SUBSCRIPTION_SIZE;
    const type = input.getUint8(at + 8);
    const event: PollEvent = { userdata: input.getBigUint64(at, true), type };
    if (type === EVENTTYPE_CLOCK) {
      // Every deadline is kept in MONOTONIC time.
      let deadline = input.getBigUint64(at + 24, true);
      if (input.getUint16(at + 40, true) & SUBCLOCKFLAGS_ABSTIME) {
        const id = input.getUint32(at + 16, true);
        if (id === CLOCKID_REALTIME) deadline += started - realtime;
        else if (id !== CLOCKID_MONOTONIC) return E_INVAL;
      } else {
        if (deadline === 0n) zero ??= event;
        deadline += started;
      }
      if (!clock || deadline < clock.deadline) clock = { event, deadline };
      continue;
    }
    if (type !== EVENTTYPE_FD_READ && type !== EVENTTYPE_FD_WRITE) return E_INVAL;
    const entry = ctx.fds.get(input.getUint32(at + 16, true));
    if (entry?.type === 'file')
      return hasRight(entry, RIGHTS_POLL_FD_READWRITE) ? E_PERM : E_NOTCAPABLE;
    if (entry?.type === 'dir') return E_NOTCAPABLE;
    if (!entry) ready[i] = { ...event, errno: E_BADF };
    else if (entry.type !== 'stdin') ready[i] = type === EVENTTYPE_FD_WRITE ? event : undefined;
    else if (type === EVENTTYPE_FD_READ) {
      const state = waitStdin(ctx, entry, 0);
      if (state === 'file') return E_PERM;
      if (state !== 'none') ready[i] = readable(event, state);
      stdin = entry;
      stdinReads.push(event);
    }
  }

  let result = ready.filter((event) => event !== undefined);
  if (zero) result = [zero];
  else if (result.length === 0) {
    // Asking stdin's holder above can take time: the clock ran.
    const timeout = clock
      ? Number(clock.deadline - clockNow(CLOCKID_MONOTONIC)!) / 1e6
      : Number.POSITIVE_INFINITY;
    if (timeout > 0) {
      if (stdin) {
        const state = waitStdin(ctx, stdin, timeout);
        if (state !== 'none') result = stdinReads.map((event) => readable(event, state));
      } else {
        // Only fds that never become ready (reading stdout, writing stdin): Node waits forever.
        if (!clock) return E_BADF;
        sleepSync(timeout);
      }
    }
    if (result.length === 0 && clock) result = [clock.event];
  }

  const output = ctx.view();
  result.forEach((event, i) => {
    const at = events + i * EVENT_SIZE;
    output.setBigUint64(at, event.userdata, true);
    output.setUint16(at + 8, event.errno ?? E_SUCCESS, true);
    output.setUint8(at + 10, event.type);
    output.setBigUint64(at + 16, 0n, true);
    output.setUint16(at + 24, event.flags ?? 0, true);
  });
  output.setUint32(eventCount, result.length, true);
  return E_SUCCESS;
}
