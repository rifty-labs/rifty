/**
 * [fault: concurrent-same-key] Another `listen` takes a port of a project's table between a socket's check
 * of who has it and its knock: the connection is the last listener's, as Node's in its backlog is.
 */
import { createHook } from 'node:async_hooks';
import {
  createPortTable,
  endRun,
  inheritPortTable,
  portTableForWorker,
  realmRecord,
  takePort,
} from '@riftydev/io';
import { afterEach, beforeEach, expect, it, onTestFinished } from 'vitest';
import net from '../net.ts';
import type { Inflow, PipeFrame } from '../pipe.ts';
import { kAccept } from '../port-registrations.ts';
import { postOnce, serveSiblingRealms } from './loopback.ts';
import { openFrames, openFramesBy, portName } from './port-knock.ts';
import { holdRealm } from './realm-life.ts';

const TABLE = Symbol.for('rifty.host.port-table.v1');
beforeEach(() => createPortTable());
afterEach(() => Reflect.deleteProperty(realmRecord, TABLE));

/** A port taken as another process does: its run. */
const inAnother = (port: number) => {
  const other = portTableForWorker();
  const mine = Object.getOwnPropertyDescriptor(realmRecord, TABLE) as PropertyDescriptor;
  Reflect.deleteProperty(realmRecord, TABLE);
  inheritPortTable(other);
  takePort(port, 'bytes');
  Object.defineProperty(realmRecord, TABLE, mine);
  return other?.run;
};

it('a listener that takes the port past the check of a socket that knocks does not hear it', async () => {
  // A process that runs: its client is connected as the kernel's backlog has it.
  await holdRealm();
  const owner = inAnother(3101);
  const heard: PipeFrame[] = [];
  const accept = async (connection: string, _realm: string, _from: unknown, inflow?: Inflow) => {
    inflow?.take((frame) => heard.push(frame));
    postOnce(connection, { accept: 'another realm' }, { data: new TextEncoder().encode('220') });
    return true;
  };
  // Hears nothing of the port until it has it.
  const stop = serveSiblingRealms(
    3101,
    Object.assign(() => new Response(), { [kAccept]: accept }),
  );
  // The socket's first channel, its connection's: it has checked who has the port by then.
  let changed = false;
  // Not past its knock's: who has the port is in the frame by then, and the change proves nothing.
  let knocks = false;
  const open = openFrames;
  openFramesBy((name) => {
    knocks ||= name === portName(3101);
    return open(name);
  });
  onTestFinished(() => openFramesBy(open));
  const change = createHook({
    init(_id, type) {
      if (type !== 'MESSAGEPORT') return;
      change.disable();
      endRun(owner);
      changed = !knocks && takePort(3101, 'bytes');
    },
  }).enable();
  const socket = net.connect(3101);
  socket.write('mail');
  const outcome = await new Promise((resolve) => {
    socket.once('error', (err) => {
      const { syscall, code } = err as NodeJS.ErrnoException;
      resolve(`${syscall} ${code}`);
    });
    socket.once('data', (data) => resolve(String(data)));
  });
  change.disable();
  expect(changed).toBe(true);
  expect(outcome).toBe('read ECONNRESET');
  expect(heard).toEqual([]);
  socket.destroy();
  stop();
});
