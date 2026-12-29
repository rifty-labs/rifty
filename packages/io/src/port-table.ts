/**
 * Who listens on a port, for every process of one project: a table in shared memory, so `listen`
 * has its answer before it returns, whatever the owner's thread does, as from the kernel in Node.
 * Nothing here waits. A cell is changed by `compareExchange` alone.
 *
 * An owner is a run, one start of one Worker: a pid may be given again, a run's number is not. A
 * dead run's ports are free from the moment it is marked, and what its thread still writes is a
 * dead owner's. Only a run that ended frees them: its Worker as its program ends, or the realm that
 * ends the Worker, whichever knows first. A run whose starter is dead is dead with it.
 */
import { realmRecord } from './realm-record.ts';

const PORTS = 65_536;
/** Slots of runs that live at one time; a run's number is its slot and how often that was used. */
const SLOTS = 4096;
const HINT = SLOTS * 2;
/** How many times a port was taken. */
const BINDS = HINT + 1;
/** A cell: its run, `CLIENT`, which take of a port it was, `BYTES`. A number holds it. */
const OWNERS = SLOTS + 1;
/** In place of the starter. No run has this number: the last slot is not used. */
const DEAD = 0xffff_ffffn;
/** On the cell of a port that a client connects from: nobody listens on it. No run's number has this bit. */
const CLIENT = 0x8000_0000;
const TAKES = 2 ** 20;
/** On the cell of a port whose server reads a client's bytes; without it that one answers requests. */
const BYTES = 2 ** 52;
const LOW = 0xffff_ffffn;

export interface PortTable {
  readonly memory: SharedArrayBuffer;
  readonly run: number;
  /** The project's name: the channels of its ports are its own, another project's on its port hears none. */
  readonly project: string;
}

// Read now: a guest may replace them.
const { load, add, compareExchange } = Atomics;

interface Cells {
  /** Per slot: the starter's number (0: none) above the run's own. */
  readonly runs: BigUint64Array<SharedArrayBuffer>;
  readonly words: Uint32Array<SharedArrayBuffer>;
  readonly ports: BigUint64Array<SharedArrayBuffer>;
}

// A Worker bootstrap and its entry can contain separate copies of io. A function: no walk of a
// realm's objects reaches the shared buffer.
const TABLE = Symbol.for('rifty.host.port-table.v1');

type Own = Cells & PortTable;

function own(): Own | undefined {
  return (realmRecord as { [TABLE]?: () => Own })[TABLE]?.();
}

function cellsOf(memory: SharedArrayBuffer): Cells {
  const cells = new BigUint64Array(memory);
  return { runs: cells, words: new Uint32Array(memory), ports: cells.subarray(OWNERS) };
}

function publish(table: PortTable): void {
  const value: Own = { ...table, ...cellsOf(table.memory) };
  Object.defineProperty(realmRecord, TABLE, { value: () => value, configurable: true });
}

/** The Worker that owns a project, before it starts another one. */
export function createPortTable(): void {
  const memory = new SharedArrayBuffer((OWNERS + PORTS) * 8);
  const project = Math.random().toString(36).slice(2);
  publish({ memory, run: startRun(cellsOf(memory), 0), project });
}

/** From the starter's first message. */
export function inheritPortTable(table: PortTable | undefined): void {
  if (table !== undefined && own() === undefined) publish(table);
}

/** For a Worker to start; its starter calls {@link endRun} as it ends it. */
export function portTableForWorker(): PortTable | undefined {
  const table = own();
  return table && { memory: table.memory, run: startRun(table, table.run), project: table.project };
}

function startRun(cells: Cells, starter: number): number {
  const from = add(cells.words, HINT, 1);
  for (let i = 0; i < SLOTS - 1; i++) {
    const slot = (from + i) % (SLOTS - 1);
    const was = load(cells.runs, slot);
    const last = Number(was & LOW);
    if (last !== 0 && lives(cells, last)) continue;
    const next = (last === 0 ? slot + SLOTS : last + SLOTS) % CLIENT;
    const run = next < SLOTS ? next + SLOTS : next;
    const now = (BigInt(starter) << 32n) | BigInt(run);
    if (compareExchange(cells.runs, slot, was, now) === was) return run;
  }
  throw Object.assign(new Error(`spawn EAGAIN: ${SLOTS - 1} processes and threads run already`), {
    code: 'EAGAIN',
    errno: -11,
    syscall: 'spawn',
  });
}

/** It and those above it are not dead. */
function lives({ runs }: Cells, run: number): boolean {
  for (let at = run; at !== 0; ) {
    const record = load(runs, at % SLOTS);
    if (Number(record & LOW) !== at || record >> 32n === DEAD) return false;
    at = Number(record >> 32n);
  }
  return true;
}

/** `true` for whoever marked it dead, once. Its ports are free from here on. */
export function endRun(run = own()?.run): boolean {
  const cells = own();
  if (cells === undefined || run === undefined) return false;
  const was = load(cells.runs, run % SLOTS);
  if (Number(was & LOW) !== run || was >> 32n === DEAD) return false;
  return compareExchange(cells.runs, run % SLOTS, was, (DEAD << 32n) | BigInt(run)) === was;
}

export function hasPortTable(): boolean {
  return own() !== undefined;
}

/** The project of this table; none without one. */
export const portProject = (): string | undefined => own()?.project;

/** Which listener has it, another one after each `listen`; 0: none, or no table here. */
export function portBind(port: number): number {
  const cells = own();
  const cell = cells === undefined ? 0 : Number(load(cells.ports, port));
  return cell !== 0 && !isClient(cell) && lives(cells as Cells, runOf(cell)) ? cell : 0;
}

/** Whether that listener reads a client's bytes. */
export const bindReadsBytes = (bind: number): boolean => bind >= BYTES;

const runOf = (cell: number): number => cell % CLIENT;
const isClient = (cell: number): boolean => cell % (2 * CLIENT) >= CLIENT;

/** The live run that has it; 0: none, or no table here. */
export const portOwner = (port: number): number => runOf(portBind(port));

/** `false`: this run is dead, or another one has it. Without a table nobody can tell. */
export function ownsPort(port: number): boolean {
  const cells = own();
  return cells === undefined || portOwner(port) === cells.run;
}

/** What a port is taken for: to answer requests, to read bytes, to connect from. */
export type PortUse = 'requests' | 'bytes' | 'client';

/** `false`: a live run has it, this one included. */
export function takePort(port: number, use: PortUse = 'requests'): boolean {
  const cells = own();
  if (cells === undefined) return true;
  const take = add(cells.words, BINDS, 1) % TAKES;
  const flag = use === 'client' ? CLIENT : use === 'bytes' ? BYTES : 0;
  const cell = BigInt(cells.run + flag + take * 2 ** 32);
  for (;;) {
    const was = load(cells.ports, port);
    if (was !== 0n && lives(cells, runOf(Number(was)))) return false;
    if (compareExchange(cells.ports, port, was, cell) === was) return true;
  }
}

/** No-op if this run does not have it. */
export function leavePort(port: number, client = false): void {
  const cells = own();
  if (cells === undefined) return;
  const was = load(cells.ports, port);
  if (runOf(Number(was)) === cells.run && isClient(Number(was)) === client)
    compareExchange(cells.ports, port, was, 0n);
}
