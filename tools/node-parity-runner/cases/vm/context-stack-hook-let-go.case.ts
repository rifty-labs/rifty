import type { ParityCase } from '../../src/types.ts';

/** `Error.prepareStackTrace` of a context is the context's: it formats while the context lives, and holds it no longer. */
const c: ParityCase = {
  code: `
    const vm = require('node:vm');
    const v8 = require('node:v8');
    v8.setFlagsFromString('--expose-gc');
    const collect = vm.runInNewContext('gc');
    v8.setFlagsFromString('--no-expose-gc');
    const settle = () => new Promise((done) => setTimeout(() => { collect(); done(); }, 5));
    const hook = "Error.prepareStackTrace = (error, trace) => 'mine ' + error.message + ' ' + (trace.length > 0);";
    const stack = (error) => String(error.stack).split('\\n')[0];
    /** Ends with \`end()\`. */
    const world = (code, globals = {}) => {
      let context = vm.createContext(globals);
      const ref = new WeakRef(context);
      const run = (text) => vm.runInContext(text, context);
      if (code) console.log(run(code));
      return { run, ref, end() { context = undefined; } };
    };
    // The body of the callsites package.
    const callsites = "{ const old = Error.prepareStackTrace; Error.prepareStackTrace = (_, trace) => trace; const { stack } = new Error(); Error.prepareStackTrace = old; Array.isArray(stack) }";
    const tests = {
      async 'lets go'() {
        for (const code of [
          hook + "new Error('a').stack",
          "Error['prepareStackTrace'] = function own() { return 'own'; }; new Error('b').stack",
          "{ let f; f = Error.prepareStackTrace = (error) => 'chained'; } new Error('c').stack",
          "Error.prepareStackTrace = (0, (error) => 'last'); new Error('d').stack",
          "eval('Error.prepareStackTrace = () => 1'); Function('Error.prepareStackTrace = () => 2')(); String(new Error('e').stack)",
        ]) {
          const one = world(code);
          await settle();
          console.log(one.ref.deref() !== undefined, String(one.run("new Error('later').stack")));
          one.end();
          await settle();
          console.log(one.ref.deref() === undefined, stack(new Error('after')));
        }
      },
      async "the program's own is there again"() {
        Error.prepareStackTrace = (error) => 'main ' + error.message;
        const one = world(hook + '1');
        one.end();
        await settle();
        console.log(stack(new Error('d')));
      },
      async 'the program borrows the slot'() {
        for (const own of [undefined, (error) => 'main ' + error.message]) {
          Error.prepareStackTrace = own;
          const one = world(hook + '1');
          console.log((0, eval)(callsites), one.run("new Error('in').stack"));
          await settle();
          console.log(one.run("new Error('in').stack"));
          one.end();
          await settle();
          console.log(one.ref.deref() === undefined, stack(new Error('d')));
        }
      },
      async 'the context borrows the slot'() {
        const one = world(hook + callsites);
        await settle();
        console.log(one.run("new Error('in').stack"));
        const two = world(callsites);
        one.end();
        two.end();
        await settle();
        console.log(one.ref.deref() === undefined, two.ref.deref() === undefined, stack(new Error('d')));
      },
      async 'other objects and a refused write'() {
        for (const code of [
          "var o = {}; o.prepareStackTrace = null",
          "class My extends Error {}; My.prepareStackTrace = undefined",
          "var o = {}; o.prepareStackTrace = () => 'not it'; 1",
        ]) {
          const one = world(hook + code);
          await settle();
          console.log(one.run("new Error('in').stack"));
        }
      },
      async "a function of the program's, set by both"() {
        const start = (word) => {
          const hook = (error) => word + error.message;
          const globals = { hook };
          const one = world('Error.prepareStackTrace = hook; 1', globals);
          Error.prepareStackTrace = hook;
          delete globals.hook;
          return one;
        };
        const borrow = () => {
          const old = Error.prepareStackTrace;
          Error.prepareStackTrace = () => 'borrowed';
          console.log(new Error().stack);
          Error.prepareStackTrace = old;
        };
        for (const act of [function nothing() {}, borrow]) {
          const one = start(act.name + ' ');
          act();
          one.end();
          await settle();
          await settle();
          console.log(one.ref.deref() === undefined, stack(new Error('d')));
        }
      },
      async "a function the program takes from a context's object"() {
        const start = () => {
          const one = world();
          Error.prepareStackTrace = one.run("var o = {}; o.prepareStackTrace = (error) => 'taken ' + error.message; o.prepareStackTrace");
          return one;
        };
        start().end();
        await settle();
        await settle();
        console.log(stack(new Error('d')));
      },
      async 'put back as a property'() {
        Error.prepareStackTrace = (error) => 'one ' + error.message;
        const first = world(hook + '1');
        (() => {
          const value = Error.prepareStackTrace;
          Error.prepareStackTrace = () => 'borrowed';
          Object.defineProperty(Error, 'prepareStackTrace', { value, writable: true, enumerable: true, configurable: true });
        })();
        world('Error.prepareStackTrace; 1').end();
        first.end();
        await settle();
        await settle();
        console.log(stack(new Error('d')));
      },
      async 'a context that sets none on Error'() {
        const one = world("var o = {}; o.prepareStackTrace = () => 'not it'; 1");
        (() => {
          const word = 'main ';
          Error.prepareStackTrace = (error) => word + error.message;
        })();
        one.end();
        await settle();
        console.log(stack(new Error('d')));
      },
      async 'values and text'() {
        console.log(world().run("var o = {}; [o.prepareStackTrace = (1, 2), o.prepareStackTrace, (o.prepareStackTrace = 1, 'b'), (o['prepareStackTrace'] = [3])[0]].join()"));
        console.log(world().run("(function f(o) { o.prepareStackTrace = (1, \\"b\\"); o.prepareStackTrace /* a */ = /* b */ ((x) => x) ; Error['prepareStackTrace'] = { a: [')'] }['a']; globalThis.Error.prepareStackTrace = (1, \\"b\\"); }).toString()"));
      },
    };
    (async () => {
      for (const name in tests) {
        console.log('--', name);
        await tests[name]();
        Error.prepareStackTrace = undefined;
      }
    })();
  `,
};

export default c;
