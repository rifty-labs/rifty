import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseNodeCommandLine } from '../../internal/node-command-line.ts';
import { installNodeStartupOptions } from '../../internal/node-startup-options.ts';
import { setVmEngineOverride } from './engine-config.ts';
import * as vm from './index.ts';
import { scopeEngine } from './scope-engine-file.ts';

// What a program sees of the modules is `vm/modules` of the parity runner; here what it does not.
interface Made {
  readonly namespace: Record<string, unknown>;
  link(linker: (specifier: string) => unknown): Promise<void>;
  evaluate(): Promise<undefined>;
}
type Class = new (...args: unknown[]) => Made;

const start = (...args: string[]) =>
  installNodeStartupOptions(parseNodeCommandLine([...args, 'main.js'], undefined).values);
const classes = () => {
  start('--experimental-vm-modules');
  return vm.vmBuiltin() as Record<'Module' | 'SourceTextModule' | 'SyntheticModule', Class>;
};

afterEach(() => {
  start();
  setVmEngineOverride(undefined);
  vi.restoreAllMocks();
});

it('without the flag there are none, and the engine is not asked', () => {
  start();
  const asked = vi.spyOn(scopeEngine, 'modules');
  expect(vm.vmBuiltin()).toBe(vm.default);
  expect(Object.keys(vm.default)).not.toContain('SourceTextModule');
  expect(asked).not.toHaveBeenCalled();
});

describe('with the quickjs engine', () => {
  it('a module of a context is refused as it is made; one of no context works', async () => {
    const { SourceTextModule, SyntheticModule } = classes();
    const context = vm.createContext({});
    setVmEngineOverride('quickjs');
    const why = 'the quickjs engine runs scripts only; modules need the default vm engine';
    expect(() => new SourceTextModule('', { context })).toThrow(
      `Not implemented: vm.SourceTextModule.context (${why})`,
    );
    expect(() => new SyntheticModule([], () => {}, { context })).toThrow(
      `Not implemented: vm.SyntheticModule.context (${why})`,
    );
    const own = new SourceTextModule('export default 1');
    await own.link(() => undefined);
    await own.evaluate();
    expect(own.namespace.default).toBe(1);
  });
});

it('a graph goes with its context', async () => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  const { SourceTextModule, SyntheticModule } = classes();
  const held: WeakRef<object>[] = [];
  const run = async (i: number) => {
    const context = vm.createContext({ i });
    const made = new Map<string, Made>();
    const linker = (specifier: string) => {
      const known = made.get(specifier);
      if (known) return known;
      const module =
        specifier === 'host'
          ? new SyntheticModule(['v'], () => {}, { context })
          : new SourceTextModule('import "a"; import "host"; export const big = new Array(9);', {
              context,
              identifier: specifier,
            });
      made.set(specifier, module);
      return module;
    };
    const root = new SourceTextModule('export * from "a"; export default i', { context });
    await root.link(linker);
    await root.evaluate();
    expect(root.namespace.default).toBe(i);
    held.push(
      new WeakRef(context),
      new WeakRef(root),
      ...[...made.values()].map((m) => new WeakRef(m)),
    );
  };
  for (let i = 0; i < 5; i++) await run(i);
  for (let i = 0; i < 20 && held.some((ref) => ref.deref()); i++) {
    await new Promise((resolve) => setTimeout(resolve));
    gc();
  }
  expect(held.filter((ref) => ref.deref())).toHaveLength(0);
});
