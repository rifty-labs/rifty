/**
 * This realm's Node startup options (ADR-0449): what its program was started with, compiled
 * from `process.execArgv` and `NODE_OPTIONS` before any of its code runs. A `Symbol.for` key:
 * every bundle copy in the realm reads one record.
 */

import { realmRecord } from '@riftydev/io';
import type { NodeCommandLine } from './node-command-line.ts';

export interface NodeStartupOptions {
  /** `--require` operands in order, resolved from the program's cwd. */
  readonly preloads: readonly string[];
  /** `--import` operands in order, imported from the program's cwd after `preloads`. */
  readonly imports: readonly string[];
  /** User conditions, added to Node's defaults for every resolution. */
  readonly conditions: readonly string[];
  /** `--experimental-import-meta-resolve`: `import.meta.resolve` honours its parent. */
  readonly importMetaResolve: boolean;
  /** `process.sourceMapsEnabled`: `--enable-source-maps`, then the program's own setting. */
  sourceMaps: boolean;
  /** `--check`: the program is compiled, not run. */
  readonly check: boolean;
  /** `--help`: printed instead of a program, over every option given. */
  readonly help: NodeCommandLine['values'] | undefined;
  readonly inputType: string | undefined;
  /** `--disable-warning`: codes and names the default printer skips. */
  readonly disabledWarnings: readonly string[];
  /** What this program was told it runs without. */
  readonly toldUndelivered: Set<string>;
  /**
   * One byte for all threads of the process: 1 once it was told that stack traces are not mapped.
   * A call: no shared memory lies open on a realm's globals.
   */
  readonly mapsTold: () => Uint8Array;
}

const RECORD = Symbol.for('rifty.runtime-js.node-startup-options.v2');

const processByte = () => new Uint8Array(new (globalThis.SharedArrayBuffer ?? ArrayBuffer)(1));

function compile(
  values: NodeCommandLine['values'],
  mapsTold: Uint8Array = processByte(),
): NodeStartupOptions {
  const list = (name: string) =>
    Object.freeze([...((values.get(name) as readonly string[] | undefined) ?? [])]);
  return {
    preloads: list('--require'),
    imports: list('--import'),
    conditions: list('--conditions'),
    importMetaResolve: values.get('--experimental-import-meta-resolve') === true,
    sourceMaps: values.get('--enable-source-maps') === true,
    check: values.get('--check') === true,
    help: values.get('--help') === true ? values : undefined,
    inputType: values.get('--input-type') as string | undefined,
    disabledWarnings: list('--disable-warning'),
    toldUndelivered: new Set<string>(),
    mapsTold: () => mapsTold,
  };
}

const NONE = compile(new Map());

/** `mapsTold`: a Worker thread's, its creator's byte. */
export function installNodeStartupOptions(
  values: NodeCommandLine['values'],
  mapsTold?: Uint8Array,
): void {
  const value = compile(values, mapsTold);
  Object.defineProperty(realmRecord, RECORD, { value, configurable: true });
}

/** This realm's startup options; none outside a started Node program. */
export function nodeStartupOptions(): NodeStartupOptions {
  return (realmRecord as { [RECORD]?: NodeStartupOptions })[RECORD] ?? NONE;
}

/** Whether to say that stack traces are not mapped: once a process, its threads included. */
export const tellsOfMaps = (): boolean =>
  Atomics.exchange(nodeStartupOptions().mapsTold(), 0, 1) === 0;

/** Names, once a program, what it runs without and the option that asked for it. */
export function tellUndelivered(
  undelivered: NodeCommandLine['undelivered'],
  write: (text: string) => unknown,
): void {
  const { toldUndelivered } = nodeStartupOptions();
  for (const [option, missing] of undelivered) {
    if (toldUndelivered.has(missing)) continue;
    toldUndelivered.add(missing);
    if (option === '--enable-source-maps' && !tellsOfMaps()) continue;
    write(`rifty: ${option}: ${missing}\n`);
  }
}
