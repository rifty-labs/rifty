/**
 * Importable-but-loud stubs for low-traffic Node builtins. Vite and some
 * transitive deps reach for these at module load time but almost never call
 * into them on the dev path. Every access throws so we notice if one does.
 */
import { NotImplementedError } from '@riftydev/io';
import { AsyncResource, asyncLocalStorage } from '@riftydev/io/internal';
import { runtimeProxy } from '../internal/proxy-identity.ts';
import { coverage } from '../module-loader/coverage-edits.ts';
import { getHeapSpaceStatistics, setFlagsFromString } from './loud-members.ts';
import { lateMembers } from './node-members/index.ts';
import { readActiveNodeProcess } from './process-bootstrap-identity.ts';
import { getHeapStatistics } from './v8-heap-statistics.ts';
import { createSerdes } from './v8-serdes/index.ts';

function loudProxy(name: string): Record<string, unknown> {
  return runtimeProxy(
    {},
    {
      get(_target, prop) {
        if (prop === '__esModule') return true;
        if (typeof prop === 'symbol') return undefined;
        if (prop === 'default') return loudProxy(`${name}.default`);
        return () => {
          throw new NotImplementedError(`${name}.${String(prop)}`);
        };
      },
    },
  );
}

/** Without `NODE_V8_COVERAGE` they do nothing, as Node's: so for a child in the realm of a measured one. */
const measured = () => (coverage.of === readActiveNodeProcess() ? coverage.process : undefined);
function takeCoverage(): void {
  measured()?.write();
}
function stopCoverage(): void {
  measured()?.stop();
}

let v8: Record<string, unknown> | undefined;
export function v8Module(): Record<string, unknown> {
  v8 ??= {
    getHeapStatistics,
    getHeapSpaceStatistics,
    setFlagsFromString,
    takeCoverage,
    stopCoverage,
    ...createSerdes(),
  };
  return v8;
}

export const async_hooks = {
  createHook(_handlers: unknown): object {
    const hook = { enable: () => hook, disable: () => hook };
    return hook;
  },
  executionAsyncId(): number {
    return 0;
  },
  AsyncResource,
  /** A getter, as Node's: a program that reads it is the one that pays for context tracking. */
  get AsyncLocalStorage() {
    return asyncLocalStorage();
  },
};
export const repl = loudProxy('repl');
export const punycode = loudProxy('punycode');
export const sys = loudProxy('sys');

/** Node's member set, each a `NotImplementedError` at use: named imports link, `new` names the gap. */
function refusedModule(
  id: string,
  functions: readonly string[],
  objects: readonly string[] = [],
): Record<string, unknown> {
  const module: Record<string, unknown> = {};
  for (const key of functions) {
    module[key] = {
      // biome-ignore lint/complexity/useArrowFunction: constructible (`new inspector.Session()`).
      [key]: function () {
        throw new NotImplementedError(`${id}.${key}`);
      },
    }[key];
  }
  for (const key of objects) module[key] = loudProxy(`${id}.${key}`);
  return module;
}

/** Node's module, with Node's `url()` answer when no inspector listens: rifty has none to open. */
const refusedInspector = (id: string, members: Parameters<typeof lateMembers>[0]) =>
  Object.assign(
    refusedModule(
      id,
      ['open', 'close', 'url', 'waitForDebugger'],
      ['console', 'Network', 'NetworkResources', 'DOMStorage'],
    ),
    { url },
    lateMembers(members, 'Session'),
  );
function url(): undefined {}
export const inspector = refusedInspector('inspector', (all) => all.inspector);
export const inspectorPromises = refusedInspector(
  'inspector/promises',
  (all) => all.inspectorPromises,
);
