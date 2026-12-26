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
  /** `--enable-source-maps`: `process.sourceMapsEnabled` at the start. */
  readonly sourceMaps: boolean;
  /** `--check`: the program is compiled, not run. */
  readonly check: boolean;
  /** `--help`: printed instead of a program, over every option given. */
  readonly help: NodeCommandLine['values'] | undefined;
  readonly inputType: string | undefined;
  /** `--[no-]strip-types`, `--experimental-transform-types`: what happens to a `.ts`. */
  readonly typeScript: 'strip' | 'transform' | false;
  /** `--disable-warning`: codes and names the default printer skips. */
  readonly disabledWarnings: readonly string[];
  /** What this program was told it runs without. */
  readonly toldUndelivered: Set<string>;
}

const RECORD = Symbol.for('rifty.runtime-js.node-startup-options.v3');

function compile(values: NodeCommandLine['values']): NodeStartupOptions {
  const list = (name: string) =>
    Object.freeze([...((values.get(name) as readonly string[] | undefined) ?? [])]);
  return Object.freeze({
    preloads: list('--require'),
    imports: list('--import'),
    conditions: list('--conditions'),
    importMetaResolve: values.get('--experimental-import-meta-resolve') === true,
    sourceMaps: values.get('--enable-source-maps') === true,
    check: values.get('--check') === true,
    help: values.get('--help') === true ? values : undefined,
    inputType: values.get('--input-type') as string | undefined,
    typeScript:
      values.get('--strip-types') === false
        ? false
        : values.get('--experimental-transform-types') === true
          ? 'transform'
          : 'strip',
    disabledWarnings: list('--disable-warning'),
    toldUndelivered: new Set<string>(),
  });
}

const NONE = compile(new Map());

export function installNodeStartupOptions(values: NodeCommandLine['values']): void {
  Object.defineProperty(realmRecord, RECORD, { value: compile(values), configurable: true });
}

/** This realm's startup options; none outside a started Node program. */
export function nodeStartupOptions(): NodeStartupOptions {
  return (realmRecord as { [RECORD]?: NodeStartupOptions })[RECORD] ?? NONE;
}

/** Names, once a program, what it runs without and the option that asked for it. */
export function tellUndelivered(
  undelivered: NodeCommandLine['undelivered'],
  write: (text: string) => unknown,
): void {
  const { toldUndelivered } = nodeStartupOptions();
  for (const [option, missing] of undelivered) {
    if (toldUndelivered.has(missing)) continue;
    toldUndelivered.add(missing);
    write(`rifty: ${option}: ${missing}\n`);
  }
}
