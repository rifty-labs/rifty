import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterEach, expect, it } from 'vitest';
import {
  type PortTable,
  bindReadsBytes,
  createPortTable,
  endRun,
  inheritPortTable,
  leavePort,
  ownsPort,
  portBind,
  portOwner,
  portTableForWorker,
  takePort,
} from './port-table.ts';
import { realmRecord } from './realm-record.ts';

const TABLE = Symbol.for('rifty.host.port-table.v1');
/** Runs `act` as the realm of `table`. */
function as<T>(table: PortTable | undefined, act: () => T): T {
  const mine = Object.getOwnPropertyDescriptor(realmRecord, TABLE);
  Reflect.deleteProperty(realmRecord, TABLE);
  try {
    inheritPortTable(table);
    return act();
  } finally {
    Reflect.deleteProperty(realmRecord, TABLE);
    if (mine) Object.defineProperty(realmRecord, TABLE, mine);
  }
}
const start = (): PortTable => {
  const table = portTableForWorker();
  if (table === undefined) throw new Error('no table');
  return table;
};

afterEach(() => Reflect.deleteProperty(realmRecord, TABLE));

it('a port is one run’s until it leaves it or is dead', () => {
  createPortTable();
  const a = start();
  const b = start();
  expect(as(a, () => [takePort(80), takePort(80)])).toEqual([true, false]);
  expect(as(b, () => takePort(80))).toBe(false);
  as(b, () => leavePort(80)); // Not its own.
  expect(as(b, () => takePort(80))).toBe(false);
  as(a, () => leavePort(80));
  expect(as(b, () => takePort(80))).toBe(true);
  expect(endRun(b.run)).toBe(true);
  expect(as(a, () => takePort(80))).toBe(true);
});

it('tells which run has a port, while that one lives', () => {
  createPortTable();
  const a = start();
  expect(portOwner(80)).toBe(0);
  as(a, () => takePort(80));
  expect(portOwner(80)).toBe(a.run);
  expect([as(a, () => ownsPort(80)), ownsPort(80)]).toEqual([true, false]);
  endRun(a.run);
  expect([portOwner(80), as(a, () => ownsPort(80))]).toEqual([0, false]);
  expect(as(undefined, () => [portOwner(80), ownsPort(80)])).toEqual([0, true]); // No table.
});

it('a port that a client connects from is taken, and nobody answers there', () => {
  createPortTable();
  const a = start();
  const b = start();
  expect(as(a, () => takePort(80, 'client'))).toBe(true);
  expect([portOwner(80), as(a, () => ownsPort(80))]).toEqual([0, false]);
  expect([as(a, () => takePort(80)), as(b, () => takePort(80, 'client'))]).toEqual([false, false]);
  as(a, () => leavePort(80)); // As a server: it has none here.
  expect(as(b, () => takePort(80))).toBe(false);
  as(a, () => leavePort(80, true));
  expect(as(b, () => takePort(80, 'client'))).toBe(true);
  endRun(b.run);
  expect(as(a, () => takePort(80))).toBe(true);
});

it('tells one `listen` of a run from the next, and whether its server reads bytes', () => {
  createPortTable();
  const a = start();
  as(a, () => takePort(80));
  const first = portBind(80);
  expect(portBind(80)).toBe(first);
  as(a, () => leavePort(80));
  expect(portBind(80)).toBe(0);
  as(a, () => takePort(80, 'bytes'));
  expect(portBind(80)).not.toBe(first);
  expect([bindReadsBytes(first), bindReadsBytes(portBind(80))]).toEqual([false, true]);
  expect(portOwner(80)).toBe(a.run);
  endRun(a.run);
  expect(portBind(80)).toBe(0);
});

it('is marked dead once, by whoever knows first', () => {
  createPortTable();
  const a = start();
  expect([as(a, () => endRun()), endRun(a.run), endRun(a.run)]).toEqual([true, false, false]);
});

it('what a dead run still writes is not an owner', () => {
  createPortTable();
  const a = start();
  endRun(a.run);
  expect(as(a, () => takePort(81))).toBe(true); // Its thread was not stopped yet.
  expect(takePort(81)).toBe(true);
  as(a, () => leavePort(81));
  expect(as(start(), () => takePort(81))).toBe(false);
});

it('a run is dead with the one that started it', () => {
  createPortTable();
  const a = start();
  const thread = as(a, start);
  expect(as(thread, () => takePort(82))).toBe(true);
  endRun(a.run);
  expect(takePort(82)).toBe(true);
});

it('a slot used again is another run: neither the old ports nor a late mark are its', () => {
  createPortTable();
  const first = start();
  as(first, () => takePort(83));
  endRun(first.run);
  let again = start();
  while (again.run % 4096 !== first.run % 4096) {
    endRun(again.run);
    again = start();
  }
  expect(again.run).not.toBe(first.run);
  expect(takePort(83)).toBe(true); // Of the first one: free.
  expect(as(again, () => takePort(84))).toBe(true);
  expect(endRun(first.run)).toBe(false);
  expect(takePort(84)).toBe(false);
});

it('refuses a start past its last slot, and takes one again as one ends', () => {
  createPortTable();
  const runs = Array.from({ length: 4094 }, start);
  expect(new Set(runs.map(({ run }) => run)).size).toBe(4094);
  expect(start).toThrow('spawn EAGAIN: 4095 processes and threads run already');
  endRun(runs[7]?.run);
  expect(start().run % 4096).toBe((runs[7]?.run ?? 0) % 4096);
});

it('threads that take one port at one time: one has it, each time', async () => {
  createPortTable();
  const module = fileURLToPath(new URL('./port-table.ts', import.meta.url));
  const program = `
    const { parentPort, workerData } = require('node:worker_threads');
    import(${JSON.stringify(module)}).then(({ inheritPortTable, takePort, leavePort }) => {
      inheritPortTable(workerData.table);
      const inside = new Int32Array(workerData.inside);
      let taken = 0, both = 0;
      parentPort.once('message', () => {
        for (let i = 0; i < 200000; i++) {
          const port = i % 3;
          if (!takePort(port)) continue;
          taken++;
          if (Atomics.add(inside, port, 1) !== 0) both++;
          Atomics.sub(inside, port, 1);
          leavePort(port);
        }
        parentPort.postMessage({ taken, both });
      });
      parentPort.postMessage('ready');
    });`;
  const inside = new SharedArrayBuffer(12);
  const workers = Array.from(
    { length: 4 },
    () => new Worker(program, { eval: true, workerData: { table: start(), inside } }),
  );
  await Promise.all(workers.map((worker) => once(worker, 'message')));
  const said = workers.map((worker) => once(worker, 'message'));
  for (const worker of workers) worker.postMessage('go');
  for (const [{ taken, both }] of await Promise.all(said)) {
    expect(both).toBe(0);
    expect(taken).toBeGreaterThan(0);
  }
  await Promise.all(workers.map((worker) => worker.terminate()));
});
