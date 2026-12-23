/**
 * `node:readline`, `node:readline/promises`: Node v24.16.0's own files, generated unedited
 * (`tools/publishing/generate-node-readline.mjs`, ADR-0580 conveyor). rifty writes only the bindings.
 */
import {
  NotImplementedError,
  isWritable,
  loadBuiltin,
  nodeEventsShared,
  nodeInternals,
  primordials,
} from '@riftydev/io';
import { publicNodeProcess } from './process-public.ts';
import createNodeReadline from './readline/generated/node-readline.js';
import { debuglog } from './util.ts';

type Mod = Record<string, unknown>;
const gap = (feature: string): never => {
  throw new NotImplementedError(feature);
};
const builtin = (id: string): Mod => loadBuiltin(id) ?? gap(id);
// Node's internals (`util`, `debuglog`, `isWritable`) are module bindings, never public
// slots a guest can replace before loading readline (`util.format = …`).

const bindings: Record<string, () => unknown> = {
  __proto__: null,
  events: () => builtin('events'),
  fs: () => builtin('fs'),
  os: () => builtin('os'),
  path: () => builtin('path'),
  string_decoder: () => builtin('string_decoder'),
  timers: () => builtin('timers'),
  'internal/errors': () => nodeInternals('internal/errors'),
  'internal/util': () => nodeInternals('internal/util'),
  'internal/util/inspect': () => nodeInternals('internal/util/inspect'),
  'internal/validators': () => nodeInternals('internal/validators'),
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
    (name) => gap(`internalBinding.${name}`),
    (name) => (bindings[name] ?? (() => gap(`readline.require.${name}`)))(),
    processBinding,
  );
  return load(id);
}
