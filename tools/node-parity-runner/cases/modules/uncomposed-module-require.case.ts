/**
 * A Node module the composition left out (ADR-0621), here `@riftydev/net`'s three: `require` of
 * either spelling succeeds, Node's builtin lists name it, its keys are Node's names. Use is no
 * parity: rifty throws `NotImplementedError` naming the capability
 * (`packages/runtime-js/src/module-loader/absent-builtin.test.ts`).
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  composedWithoutNet: true,
  code: `
    const mod = require('node:module');
    for (const id of ['net', 'http', 'https']) {
      const exports = require(id);
      console.log(id, JSON.stringify([
        exports === require('node:' + id),
        typeof exports,
        Object.getPrototypeOf(exports) === Object.prototype,
        // Bare \`require.resolve(id)\`: backlog runtime-js/require-resolve-bare-builtin-id.
        require.resolve('node:' + id),
        mod.isBuiltin(id),
        mod.isBuiltin('node:' + id),
        mod.builtinModules.includes(id),
        Object.keys(exports),
      ]));
    }
    // follow-redirects < 1.14.9 at load: wraps the module by prototype and assigns to the wrapper.
    const wrapped = Object.create(require('https'));
    wrapped.request = 'own';
    console.log(JSON.stringify([wrapped.request, Object.keys(wrapped)]));
  `,
};

export default c;
