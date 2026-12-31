// Its own file: a guest's death is for good in a realm (ADR-0651, ADR-0697).
import { openHostBroadcastChannel } from '@riftydev/io';
import { guestDied } from '@riftydev/kernel/internal';
import { expect, it } from 'vitest';
import { installHostAsyncKeepalive } from './host-async-keepalive.ts';

it("rifty's own channel: one open at the death is closed by it; one opened later is the dead program's, refused with the unwind", () => {
  installHostAsyncKeepalive({ BroadcastChannel } as never);
  const open = openHostBroadcastChannel('rifty-port:7440');
  guestDied();
  expect(() => open.postMessage('open')).toThrow(
    expect.objectContaining({ name: 'InvalidStateError' }),
  );
  // A loopback request needs no timer to send its frame: refused at its channel.
  expect(() => openHostBroadcastChannel('rifty-port:7441')).toThrow(
    expect.objectContaining({ code: 'RIFTY_PROCESS_EXIT' }),
  );
});
