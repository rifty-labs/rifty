/**
 * This realm's Node startup options (ADR-0449): what its program was started with, compiled
 * from `process.execArgv` and `NODE_OPTIONS` before any of its code runs. A `Symbol.for` key:
 * every bundle copy in the realm reads one record.
 */

import { forgetBuiltin, realmRecord } from '@riftydev/io';
import type { NodeCommandLine } from './node-command-line.ts';

export interface NodeStartupOptions {
  /** The tokens themselves, as its program was started: a thread inherits these, never `process.execArgv`. */
  readonly execArgv: readonly string[];
  /** The given options by Node's full name. */
  readonly values: NodeCommandLine['values'];
  /** `--require` operands in order, resolved from the program's cwd. */
  readonly preloads: readonly string[];
  /** `--import` operands in order, imported from the program's cwd after `preloads`. */
  readonly imports: readonly string[];
  /** User conditions, added to Node's defaults for every resolution. */
  readonly conditions: readonly string[];
  /** `--experimental-import-meta-resolve`: `import.meta.resolve` honours its parent. */
  readonly importMetaResolve: boolean;
  /** `--experimental-vm-modules`: `import()` in `node:vm` code calls its `importModuleDynamically`. */
  readonly vmModules: boolean;
  /** `--enable-source-maps`: `process.sourceMapsEnabled` at the start. */
  readonly sourceMaps: boolean;
  /** `--check`: the program is compiled, not run. */
  readonly check: boolean;
  /** `--help`: printed instead of a program, over every option given. */
  readonly help: NodeCommandLine['values'] | undefined;
  readonly inputType: string | undefined;
  /**
   * `WATCH_REPORT_DEPENDENCIES` in its environment (Node sets it for the child of `--watch`, whose own
   * children have it too): it tells its parent, or a thread its owner, of the modules it loads.
   */
  readonly reportsModules: 'process' | 'thread' | undefined;
  /** `--[no-]strip-types`: a `.ts` is TypeScript. */
  readonly stripTypes: boolean;
  /** `--experimental-transform-types`: how it is compiled. */
  readonly transformTypes: boolean;
  /** `--disable-warning`: codes and names the default printer skips. */
  readonly disabledWarnings: readonly string[];
  /** `--dns-result-order`: `dns.getDefaultResultOrder()` at the start. */
  readonly dnsResultOrder: string;
  /** `--unhandled-rejections`: what a rejection nobody took does. */
  readonly unhandledRejections: string;
  /** What this program was told it runs without. */
  readonly toldUndelivered: Set<string>;
}

const RECORD = Symbol.for('rifty.runtime-js.node-startup-options.v5');

function compile(
  values: NodeCommandLine['values'],
  reportsModules?: NodeStartupOptions['reportsModules'],
  execArgv: readonly string[] = [],
): NodeStartupOptions {
  const list = (name: string) =>
    Object.freeze([...((values.get(name) as readonly string[] | undefined) ?? [])]);
  return Object.freeze({
    execArgv: Object.freeze([...execArgv]),
    values,
    preloads: list('--require'),
    imports: list('--import'),
    conditions: list('--conditions'),
    importMetaResolve: values.get('--experimental-import-meta-resolve') === true,
    vmModules: values.get('--experimental-vm-modules') === true,
    sourceMaps: values.get('--enable-source-maps') === true,
    check: values.get('--check') === true,
    help: values.get('--help') === true ? values : undefined,
    inputType: values.get('--input-type') as string | undefined,
    reportsModules,
    stripTypes: values.get('--strip-types') !== false,
    transformTypes: values.get('--experimental-transform-types') === true,
    disabledWarnings: list('--disable-warning'),
    dnsResultOrder: (values.get('--dns-result-order') as string | undefined) ?? 'verbatim',
    unhandledRejections: (values.get('--unhandled-rejections') as string | undefined) ?? 'throw',
    toldUndelivered: new Set<string>(),
  });
}

const NONE = compile(new Map());

export function installNodeStartupOptions(
  values: NodeCommandLine['values'],
  reportsModules?: NodeStartupOptions['reportsModules'],
  execArgv?: readonly string[],
): void {
  const value = compile(values, reportsModules, execArgv);
  Object.defineProperty(realmRecord, RECORD, { value, configurable: true });
  forgetBuiltin('cluster');
  // A key the last program added to its `constants` is not this one's.
  forgetBuiltin('http2');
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
