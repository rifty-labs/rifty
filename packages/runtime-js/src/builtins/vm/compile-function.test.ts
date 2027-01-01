import { setFlagsFromString } from 'node:v8';
import * as nodeVm from 'node:vm';
import { NotImplementedError } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import { unpublishRuntimeGlobal } from '../../internal/worker-globals.ts';
import vm from './index.ts';

it('vm.Script: names the gap of createCachedData', () => {
  expect(() => new vm.Script('1').createCachedData()).toThrow(
    new NotImplementedError('vm.Script.createCachedData'),
  );
});

// What Node does with `vm.compileFunction` is in parity `vm/compile-function*`; here is what rifty
// refuses, and what no parity case can see.
describe('vm.compileFunction', () => {
  it('names the gap of contextExtensions', () => {
    expect(() => vm.compileFunction('return 1', [], { contextExtensions: [{}] })).toThrow(
      new NotImplementedError('vm.compileFunction.contextExtensions'),
    );
  });

  it('refuses a body with import() in syntax only the engine knows', () => {
    // Unread, its `import()` would be the browser's.
    expect(() => vm.compileFunction("if (0) f()++; return import('node:path')")).toThrow(
      new NotImplementedError('vm.host.syntax', 'Assigning to rvalue (1:30)'),
    );
  });

  // A scan of quadratic time takes minutes here: the runner's own timeout.
  it('places a syntax error behind a long string', () => {
    const code = `const png = "${'QUJD'.repeat(125_000)}";\nconst s = "open;\n`;
    expect(() => vm.compileFunction(code)).toThrow(SyntaxError);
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
