/**
 * `node:readline`, `node:readline/promises`: Node v24.16.0's own files, generated unedited
 * (`tools/publishing/generate-node-readline.mjs`, ADR-0580 conveyor). rifty writes only the bindings.
 */
import {
  NotImplementedError,
  isWritable,
  loadBuiltin,
  nodeEventsShared,
  primordials,
} from '@riftydev/io';
import { kIsNodeError } from '@riftydev/io/errors';
import { icuStringWidth } from '@riftydev/io/internal';
import { publicNodeProcess } from './process-public.ts';
import createNodeReadline from './readline/generated/node-readline.js';
import { isNativeError, isPromise } from './util-types.ts';
import { debuglog, format, inspect } from './util.ts';

type Mod = Record<string, unknown>;
const gap = (feature: string): never => {
  throw new NotImplementedError(feature);
};
const builtin = (id: string): Mod => loadBuiltin(id) ?? gap(id);
// Node's internals (`util`, `types`, `debuglog`, `isWritable`) are module bindings, never public
// slots a guest can replace before loading readline (`util.format = …`).

const internalBindings: Record<string, () => unknown> = {
  __proto__: null,
  config: () => ({ hasIntl: true }),
  icu: () => ({ getStringWidth: icuStringWidth }),
  types: () => ({ isNativeError, isPromise }),
} as unknown as Record<string, () => unknown>;

const bindings: Record<string, () => unknown> = {
  __proto__: null,
  buffer: () => builtin('buffer'),
  events: () => builtin('events'),
  fs: () => builtin('fs'),
  os: () => builtin('os'),
  path: () => builtin('path'),
  string_decoder: () => builtin('string_decoder'),
  timers: () => builtin('timers'),
  // `inspect`/`format` of `internal/util/inspect`'s prelude.
  util: () => ({ format, inspect }),
  'internal/events/abort_listener': () => nodeEventsShared('internal/events/abort_listener'),
  'internal/events/symbols': () => nodeEventsShared('internal/events/symbols'),
  // Node's own `internal/streams/utils` predicate, as `stream.isWritable` exports it.
  'internal/streams/utils': () => ({ isWritable }),
  'internal/util/debuglog': () => ({ debuglog }),
  // No permission model: `--permission` is not a rifty flag.
  'internal/process/permission': () => ({
    isEnabled: () => false,
    has: () => gap('process.permission'),
  }),
  'internal/v8/startup_snapshot': () => ({ namespace: { isBuildingSnapshot: () => 0 } }),
  'rifty/io-errors': () => ({ kIsNodeError }),
} as unknown as Record<string, () => unknown>;

/** `process` as Node's readline reads it: each member read from the active process at use. */
const call =
  (key: string) =>
  (...args: unknown[]): unknown => {
    const process = publicNodeProcess() as Mod;
    return primordials.ReflectApply(process[key] as (...a: never[]) => unknown, process, args);
  };
const processBinding = primordials.ObjectFreeze({
  get env() {
    return (publicNodeProcess() as Mod).env;
  },
  get platform() {
    return (publicNodeProcess() as Mod).platform;
  },
  get pid() {
    return (publicNodeProcess() as Mod).pid;
  },
  emitWarning: call('emitWarning'),
  kill: call('kill'),
  nextTick: call('nextTick'),
  once: call('once'),
});

let load: ((id: string) => Mod) | undefined;
/** The realm's one generated set, created on first `require`. */
export function nodeReadline(id: 'readline' | 'readline/promises' | 'internal/readline/interface') {
  load ??= createNodeReadline(
    primordials,
    (name) => (internalBindings[name] ?? (() => gap(`internalBinding.${name}`)))(),
    (name) => (bindings[name] ?? (() => gap(`readline.require.${name}`)))(),
    processBinding,
  );
  return load(id);
}
