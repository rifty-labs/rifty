import { setFlagsFromString } from 'node:v8';
import * as nodeVm from 'node:vm';
import { NotImplementedError } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import { unpublishRuntimeGlobal } from '../../internal/worker-globals.ts';
import vm from './index.ts';

// What Node does with `vm.compileFunction` is in parity `vm/compile-function*`; here is what rifty
// refuses, and what no parity case can see.
describe('vm.compileFunction', () => {
  it.each([
    ['cachedData', { cachedData: new Uint8Array() }],
    ['produceCachedData', { produceCachedData: true }],
    ['contextExtensions', { contextExtensions: [{}] }],
  ])('names the gap of %s', (name, options) => {
    expect(() => vm.compileFunction('return 1', [], options)).toThrow(
      new NotImplementedError(`vm.compileFunction.${name}`),
    );
  });

  it('places a syntax error behind a long string in linear time', () => {
    const code = `const png = "${'QUJD'.repeat(125_000)}";\nconst s = "open;\n`;
    const start = performance.now();
    expect(() => vm.compileFunction(code)).toThrow(SyntaxError);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  // Node's own assertion kills the process.
  it.each(['a b', 'a = 1', '...a', '{ a }', 'a, b', '', ' a', 'a/**/', '1'])(
    'refuses the parameter %j',
    (name) => {
      expect(() => vm.compileFunction('return 1', [name])).toThrow(SyntaxError);
    },
  );

  it('import() of the main loader is refused where no loader runs the program', async () => {
    unpublishRuntimeGlobal('importFrom');
    const load = vm.compileFunction('return import("node:fs")', [], {
      importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
    });
    await expect(load()).rejects.toThrow('vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER');
  });

  it.each([
    ['main', () => undefined],
    ['context', () => vm.createContext({})],
  ])('%s: an inner function keeps its columns once the outer one is collected', async (_, make) => {
    setFlagsFromString('--expose-gc');
    const gc = nodeVm.runInNewContext('gc') as () => void;
    const inner = vm.compileFunction('return () => { missing }', ['a'], {
      parsingContext: make(),
      filename: '/kept.js',
    })() as () => void;
    for (let i = 0; i < 3; i++) {
      gc();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    let stack = '';
    try {
      inner();
    } catch (error) {
      stack = (error as Error).stack ?? '';
    }
    expect(stack).toContain('/kept.js:1:16');
  });
});
