/**
 * `poll_oneoff`: wait for clocks and fds. Oracle: Node's `node:wasi` (uvwasi), parity
 * `wasi/poll-*`: every ready fd is reported, in subscription order; of the clocks only the earliest,
 * and one already due is reported alone; a regular file is `EPERM` (epoll refuses it), a directory
 * `ENOTCAPABLE`; `nbytes` is 0.
 *
 * preview1 where uvwasi has no usable answer: an absolute timeout is absolute (uvwasi reads it as
 * relative and sleeps for decades), an unknown fd is its own `EBADF` event (uvwasi: an event with
 * no userdata).
 */
import { type StdinState, sleepSync } from '@riftydev/io';
import {
  E_BADF,
  E_INVAL,
  E_NOTCAPABLE,
  E_PERM,
  E_SUCCESS,
  FDFLAGS_NONBLOCK,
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
  const started = performance.now();
  const input = ctx.view();
  const ready: (PollEvent | undefined)[] = [];
  const stdinReads: PollEvent[] = [];
  let stdin: FileDescriptor | undefined;
  let clock: { readonly event: PollEvent; readonly ms: number } | undefined;
  for (let i = 0; i < count; i++) {
    const at = subscriptions + i * SUBSCRIPTION_SIZE;
    const type = input.getUint8(at + 8);
    const event: PollEvent = { userdata: input.getBigUint64(at, true), type };
    if (type === EVENTTYPE_CLOCK) {
      let timeout = input.getBigUint64(at + 24, true);
      if (input.getUint16(at + 40, true) & SUBCLOCKFLAGS_ABSTIME) {
        const now = clockNow(input.getUint32(at + 16, true));
        if (now === null) return E_INVAL;
        timeout -= now;
      }
      const ms = Number(timeout) / 1e6;
      if (!clock || ms < clock.ms) clock = { event, ms };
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
      if (ctx.stdio.wait) entry.fdflags = (entry.fdflags ?? 0) | FDFLAGS_NONBLOCK;
      if (state !== 'none') ready[i] = readable(event, state);
      stdin = entry;
      stdinReads.push(event);
    }
  }

  let result = ready.filter((event) => event !== undefined);
  if (clock && clock.ms <= 0) result = [clock.event];
  else if (result.length === 0) {
    // Asking stdin's holder above can take time: the clock ran.
    const timeout = Math.max(
      0,
      (clock?.ms ?? Number.POSITIVE_INFINITY) - (performance.now() - started),
    );
    if (stdin) {
      const state = waitStdin(ctx, stdin, timeout);
      if (state !== 'none') result = stdinReads.map((event) => readable(event, state));
    } else {
      // Only fds that never become ready (reading stdout, writing stdin): Node waits forever.
      if (!clock) return E_BADF;
      sleepSync(timeout);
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
