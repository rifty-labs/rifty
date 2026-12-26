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
const OWNERS = HINT + 2;
/** In place of the starter. No run has this number: the last slot is not used. */
const DEAD = 0xffff_ffffn;
const LOW = 0xffff_ffffn;

export interface PortTable {
  readonly memory: SharedArrayBuffer;
  readonly run: number;
}

// Read now: a guest may replace them.
const { load, add, compareExchange } = Atomics;

interface Cells {
  /** Per slot: the starter's number (0: none) above the run's own. */
  readonly runs: BigUint64Array<SharedArrayBuffer>;
  readonly words: Uint32Array<SharedArrayBuffer>;
}

// A Worker bootstrap and its entry can contain separate copies of io. A function: no walk of a
// realm's objects reaches the shared buffer.
const TABLE = Symbol.for('rifty.host.port-table.v1');

type Own = Cells & PortTable;

function own(): Own | undefined {
  return (realmRecord as { [TABLE]?: () => Own })[TABLE]?.();
}

function cellsOf(memory: SharedArrayBuffer): Cells {
  return { runs: new BigUint64Array(memory, 0, SLOTS), words: new Uint32Array(memory) };
}

function publish(table: PortTable): void {
  const value: Own = { ...table, ...cellsOf(table.memory) };
  Object.defineProperty(realmRecord, TABLE, { value: () => value, configurable: true });
}

/** The Worker that owns a project, before it starts another one. */
export function createPortTable(): void {
  const memory = new SharedArrayBuffer((OWNERS + PORTS) * 4);
  publish({ memory, run: startRun(cellsOf(memory), 0) });
}

/** From the starter's first message. */
export function inheritPortTable(table: PortTable | undefined): void {
  if (table !== undefined && own() === undefined) publish(table);
}

/** For a Worker to start; its starter calls {@link endRun} as it ends it. */
export function portTableForWorker(): PortTable | undefined {
  const table = own();
  return table && { memory: table.memory, run: startRun(table, table.run) };
}

function startRun(cells: Cells, starter: number): number {
  const from = add(cells.words, HINT, 1);
  for (let i = 0; i < SLOTS - 1; i++) {
    const slot = (from + i) % (SLOTS - 1);
    const was = load(cells.runs, slot);
    const last = Number(was & LOW);
    if (last !== 0 && lives(cells, last)) continue;
    const next = (last === 0 ? slot + SLOTS : last + SLOTS) >>> 0;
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

/** The live run that has it; 0: none, or no table here. */
export function portOwner(port: number): number {
  const cells = own();
  const owner = cells === undefined ? 0 : load(cells.words, OWNERS + port);
  return owner !== 0 && lives(cells as Cells, owner) ? owner : 0;
}

/** `false`: this run is dead, or another one has it. Without a table nobody can tell. */
export function ownsPort(port: number): boolean {
  const cells = own();
  return cells === undefined || portOwner(port) === cells.run;
}

/** `false`: a live run has it, this one included. */
export function takePort(port: number): boolean {
  const cells = own();
  if (cells === undefined) return true;
  for (;;) {
    const owner = load(cells.words, OWNERS + port);
    if (owner !== 0 && lives(cells, owner)) return false;
    if (compareExchange(cells.words, OWNERS + port, owner, cells.run) === owner) return true;
  }
}

/** No-op if this run does not have it. */
export function leavePort(port: number): void {
  const cells = own();
  if (cells !== undefined) compareExchange(cells.words, OWNERS + port, cells.run, 0);
}
