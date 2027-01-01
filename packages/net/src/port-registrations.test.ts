// What holds a program's loop, and what it names, beside the page's holds (ADR-0748): the same answers
// whatever the order the holds were made in, of an earlier program too.
import { afterEach, expect, it } from 'vitest';
import {
  LoopHandle,
  handleNames,
  holdLoop,
  markPageServer,
  openHandles,
  portsHoldLoop,
  startProgram,
  tellPageWork,
} from './port-registrations.ts';

let page = false;
tellPageWork(() => page);
const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
  page = false;
  startProgram(new Set());
});

/** A hold of the page's or of a program's, held or not. */
function made(of: 'page' | 'program', held: boolean, kind?: string) {
  page = of === 'page';
  let hold: object;
  if (kind === undefined) {
    const handle = new LoopHandle();
    if (!held) handle.unref();
    ends.push(() => handle.end());
    hold = handle;
  } else {
    const release = holdLoop(() => held, kind);
    ends.push(release);
    hold = release;
  }
  page = false;
  return hold;
}

it.each([
  ['page first', ['page', 'program'] as const],
  ['program first', ['program', 'page'] as const],
])('the page’s holds are none of a program’s: %s', (_, order) => {
  const before = new Set(openHandles());
  startProgram(before);
  for (const of of order) {
    made(of, true);
    made(of, true, 'PipeWrap');
    made(of, false, 'TCPSocketWrap');
    made(of, true, '');
  }
  expect(handleNames()).toEqual(['TCPSocketWrap', 'PipeWrap']);
  expect(portsHoldLoop(before)).toBe(true);
  // The program's four: its `LoopHandle` and three `holdLoop`s, `unref()`ed too; none of the page's.
  expect(openHandles().length - before.size).toBe(4);
});

it('the page’s holds alone hold no program, nor does an earlier program’s', () => {
  made('program', true);
  const before = new Set(openHandles());
  startProgram(before);
  made('page', true);
  made('page', true, 'PipeWrap');
  expect([handleNames(), portsHoldLoop(before), openHandles().length]).toEqual([
    [],
    false,
    before.size,
  ]);
});

it('a request from another realm to the page’s server is the page’s', () => {
  const server = () => new Response();
  page = true;
  markPageServer(server);
  page = false;
  startProgram(new Set(openHandles()));
  ends.push(holdLoop(undefined, '', server), holdLoop(undefined, 'TCPSocketWrap', server));
  expect([handleNames(), portsHoldLoop(new Set())]).toEqual([[], false]);
  ends.push(holdLoop(undefined, 'TCPSocketWrap'));
  expect([handleNames(), portsHoldLoop(new Set())]).toEqual([['TCPSocketWrap'], true]);
});
