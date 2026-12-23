/**
 * Node v24.16.0's own `lib/internal/util/inspect.js` (ADR-0663), over `internals/inspect-bindings.ts`.
 * The one inspector: `node:util`, the console, `node -p`, the fatal report and every message that
 * prints a value read this instance; a guest's `util.inspect = …` replaces none of them.
 */
import { Buffer } from '../buffer.ts';
import { readBuiltinUncached } from '../builtin-registry.ts';
import { bindNodeInspect, isInternalsId, nodeInternals } from '../internals/bindings.ts';
import { installBufferInspect } from '../internals/buffer-inspect.ts';
import createNodeInspect from '../internals/generated/node-inspect.js';
import { inspectInternalBindings, inspectModules } from '../internals/inspect-bindings.ts';
import { primordials } from '../primordials/node-primordials.ts';

export { notePromise, setInspectPathToFileURL } from '../internals/inspect-bindings.ts';

export interface InspectOptions {
  showHidden?: boolean;
  /** Nesting levels before `[Object]`; `null` is no limit. Node's default is 2. */
  depth?: number | null;
  colors?: unknown;
  customInspect?: boolean;
  showProxy?: boolean;
  maxArrayLength?: number | null;
  maxStringLength?: number | null;
  breakLength?: number;
  compact?: boolean | number;
  sorted?: boolean | ((a: string, b: string) => number);
  getters?: boolean | 'get' | 'set';
  numericSeparator?: boolean;
  [option: string]: unknown;
}
export interface Inspect {
  (value: unknown, options?: InspectOptions | object): string;
  (value: unknown, showHidden?: boolean, depth?: number | null, colors?: boolean): string;
  readonly custom: symbol;
  colors: Record<string, unknown>;
  styles: Record<string, unknown>;
  defaultOptions: InspectOptions;
  replDefaults?: InspectOptions;
}
interface NodeInspectModule {
  readonly identicalSequenceRange: (a: readonly unknown[], b: readonly unknown[]) => object;
  readonly inspect: Inspect;
  readonly format: (...args: unknown[]) => string;
  readonly formatWithOptions: (inspectOptions: InspectOptions, ...args: unknown[]) => string;
  readonly stripVTControlCharacters: (text: string) => string;
  readonly getStringWidth: (text: string, removeControlChars?: boolean) => number;
  /** Runs `run` with every error stack it prints passed through `project` (the fatal report's). */
  readonly inspectWithStacks: (
    project: (stack: string, error: object) => string,
    run: () => string,
  ) => string;
}

const modules: Readonly<Record<string, unknown>> = {
  __proto__: null,
  ...inspectModules,
  buffer: { Buffer },
};
/** The active process's `cwd()`, read per call (a coloured stack's frames). */
const process = {
  cwd(): string {
    const active = readBuiltinUncached('process') as { cwd(): string } | null;
    if (active === null) throw new primordials.Error('util.inspect: no process in this realm');
    return active.cwd();
  },
};
const node = createNodeInspect(
  primordials as unknown as Readonly<Record<string, unknown>>,
  (id) => inspectInternalBindings[id],
  (id) => (isInternalsId(id) ? nodeInternals(id) : modules[id]),
  process,
)('internal/util/inspect') as unknown as NodeInspectModule;

export const {
  inspect,
  format,
  formatWithOptions,
  stripVTControlCharacters,
  getStringWidth,
  inspectWithStacks,
} = node;

// Every message of the runtime that prints a value reads this module from here on.
bindNodeInspect(node as unknown as Parameters<typeof bindNodeInspect>[0]);
installBufferInspect(Buffer, inspect);
