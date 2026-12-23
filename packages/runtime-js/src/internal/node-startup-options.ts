/**
 * This realm's Node startup options (ADR-0449): what its program was started with, compiled
 * from `process.execArgv` and `NODE_OPTIONS` before any of its code runs. A `Symbol.for` key:
 * every bundle copy in the realm reads one record.
 */

import type { NodeCommandLine } from './node-command-line.ts';

export interface NodeStartupOptions {
  /** `--require` operands in order, resolved from the program's cwd. */
  readonly preloads: readonly string[];
  /** User conditions, added to Node's defaults for every resolution. */
  readonly conditions: readonly string[];
  /** `--experimental-import-meta-resolve`: `import.meta.resolve` honours its parent. */
  readonly importMetaResolve: boolean;
  /** `--check`: the program is compiled, not run. */
  readonly check: boolean;
  readonly inputType: string | undefined;
  /** `--disable-warning`: codes and names the default printer skips. */
  readonly disabledWarnings: readonly string[];
  /** The missing diagnostics this program was told of. */
  readonly toldUndelivered: Set<string>;
}

const RECORD = Symbol.for('rifty.runtime-js.node-startup-options.v2');

function compile(values: NodeCommandLine['values']): NodeStartupOptions {
  const list = (name: string) =>
    Object.freeze([...((values.get(name) as readonly string[] | undefined) ?? [])]);
  return Object.freeze({
    preloads: list('--require'),
    conditions: list('--conditions'),
    importMetaResolve: values.get('--experimental-import-meta-resolve') === true,
    check: values.get('--check') === true,
    inputType: values.get('--input-type') as string | undefined,
    disabledWarnings: list('--disable-warning'),
    toldUndelivered: new Set<string>(),
  });
}

const NONE = compile(new Map());

export function installNodeStartupOptions(values: NodeCommandLine['values']): void {
  Object.defineProperty(globalThis, RECORD, { value: compile(values), configurable: true });
}

/** This realm's startup options; none outside a started Node program. */
export function nodeStartupOptions(): NodeStartupOptions {
  return (globalThis as { [RECORD]?: NodeStartupOptions })[RECORD] ?? NONE;
}

/** Names, once a program, each option it runs without: what the option would have shown. */
export function tellUndelivered(
  undelivered: NodeCommandLine['undelivered'],
  write: (text: string) => unknown,
): void {
  const { toldUndelivered } = nodeStartupOptions();
  for (const [missing, option] of undelivered) {
    if (toldUndelivered.has(missing)) continue;
    toldUndelivered.add(missing);
    write(`rifty: ${option}: ${missing}\n`);
  }
}
