import type { BuiltinGroup } from '@riftydev/io';
import { groupHooks } from '../../internal/group-hooks.ts';
import { endNodeTest, nodeTest, nodeTestAsked } from '../node-test/index.ts';

const builtins = {
  test: () => nodeTest().test,
  'test/reporters': () => nodeTest().reporters,
};

/** `node:test`, `node:test/reporters`, `node --test`: Node's runner, a file read on use. */
export const nodeTestBuiltins: BuiltinGroup = {
  builtins,
  install() {
    groupHooks.nodeTest = {
      builtins,
      main: (preloads) => nodeTest().main(preloads),
      asked: nodeTestAsked,
      end: endNodeTest,
    };
  },
};
