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
  linkRequests(modules: readonly unknown[]): void;
  instantiate(): void;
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

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;
/** Collections apart by a turn: a `WeakRef` read in one holds to its end. */
async function collected(done = () => false, turns = 20): Promise<void> {
  for (let i = 0; i < turns && !done(); i++) {
    await new Promise((resolve) => setTimeout(resolve));
    gc();
  }
}

describe('a program that holds less than the graph', () => {
  const graph = (context: object, root: string) => {
    const { SourceTextModule } = classes();
    const make = (text: string) => new SourceTextModule(text, { context });
    const star = make('export let star = 1; export const next = () => ++star;');
    const dep = make('export * from "star"; export let n = 1; export const add = () => ++n;');
    const main = make(`import { n, add } from "dep"; export * from "dep"; ${root}`);
    star.linkRequests([]);
    dep.linkRequests([star]);
    main.linkRequests([dep]);
    return { main, dep };
  };

  it('a promise of evaluation alone: a root with top-level await ends', async () => {
    const seen: unknown[] = [];
    const held = { go: undefined as unknown as () => void };
    const wait = new Promise<void>((resolve) => {
      held.go = resolve;
    });
    const context = vm.createContext({ seen, wait });
    const evaluation = (() => {
      const { main } = graph(context, 'await wait; add(); seen.push(n);');
      main.instantiate();
      return main.evaluate();
    })();
    await collected(undefined, 5);
    held.go();
    await evaluation;
    expect(seen).toEqual([2]);
  });

  it('the root alone, before it is instantiated', async () => {
    const seen: unknown[] = [];
    const { main } = ((g) => ({ main: g.main }))(
      graph(vm.createContext({ seen }), 'add(); seen.push(n);'),
    );
    await collected(undefined, 5);
    main.instantiate();
    await collected(undefined, 5);
    await main.evaluate();
    expect(seen).toEqual([2]);
    expect(main.namespace.star).toBe(1);
  });

  it('a function of a namespace alone reads the live binding', async () => {
    const context = vm.createContext({});
    const read = await (async () => {
      const { main } = graph(
        context,
        'import { star, next } from "dep"; export const read = () => [n, add(), n, next(), star];',
      );
      main.instantiate();
      await main.evaluate();
      return main.namespace.read as () => unknown;
    })();
    await collected(undefined, 5);
    expect(read()).toEqual([1, 2, 2, 2, 2]);
  });
});

// Walked again for each, the part linked before takes these 14 s, not 0.1 s.
it('2000 modules linked one after another', { timeout: 5000 }, async () => {
  const { SourceTextModule } = classes();
  const context = vm.createContext({});
  let last = new SourceTextModule('export const v = 1', { context });
  last.linkRequests([]);
  for (let i = 1; ; i++) {
    last.instantiate();
    await last.evaluate();
    if (i === 2000) break;
    const next = new SourceTextModule('import { v as a } from "last"; export const v = a + 1', {
      context,
    });
    next.linkRequests([last]);
    last = next;
  }
  expect(last.namespace.v).toBe(2000);
});

it('a graph goes with its context', async () => {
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
  await collected(() => !held.some((ref) => ref.deref()));
  expect(held.filter((ref) => ref.deref())).toHaveLength(0);
});
