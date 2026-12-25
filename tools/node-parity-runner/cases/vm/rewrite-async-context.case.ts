import type { ParityCase } from '../../src/types.ts';

// ADR-0636 inside a context of the `rewrite` engine (ADR-0654): both rewrites of one script, what a
// reader sees of them (source text, frames, messages), and a script that uses the insertions' own name.
export default {
  patchesSharedRealm: true,
  code: `
    globalThis.__RIFTY_VM_ENGINE = 'rewrite';
    const vm = require('node:vm');
    const { AsyncLocalStorage } = require('node:async_hooks');
    const storage = new AsyncLocalStorage();
    const pause = () => new Promise((done) => setTimeout(done, 1));
    const context = vm.createContext({ storage, pause, console, seen: [] });
    const code = [
      'const see = (label) => seen.push(label + "=" + storage.getStore());',
      'const list = async function* () { yield 1; await pause(); see("generator"); yield 2 };',
      'const quoted = async (x) => { try { await x } catch (e) { return typeof e } };',
      'async function main() {',
      '  await pause(); see("await");',
      '  for await (const n of list()) see("for await " + n);',
      '  try { await Promise.reject(new Error("no")) } catch (e) { see("catch " + e.message) }',
      '  await eval("(async () => { await pause(); see(\\\\"eval\\\\") })()");',
      '  await (0, eval)("(async () => { await pause(); see(\\\\"indirect eval\\\\") })()");',
      '  await new Function("return (async () => { await pause(); see(\\\\"Function\\\\") })()")();',
      '  see("end"); return quoted.toString() + main.toString().length;',
      '}',
      'main',
    ].join('\\n');
    const main = vm.runInContext(code, context, { filename: '/main.js' });
    const other = vm.runInContext('async () => { await pause(); await pause(); return storage.getStore() }', context);
    const fail = vm.runInContext('(async (a) => { await 0; if (a) (await a).no(); await pause(); nope })', context, { filename: '/fail.js' });
    const own = vm.runInContext('var ª = "mine"; (async () => { await pause(); return ª + storage.getStore() })', context);
    const told = (e) => console.log(e.message, e.stack.split('\\n').find((line) => line.includes('/fail.js')));
    (async () => {
      const [text, outer] = await Promise.all([
        storage.run('A', main), storage.run('B', other),
        storage.run('C', fail).catch(told), storage.run('C', () => fail({})).catch(told),
      ]);
      console.log(text, outer);
      console.log(context.seen.join('\\n'));
      console.log(await storage.run('D', own), context.ª, Object.keys(context).join());
      vm.runInContext('typeof ª', vm.createContext({ console }));
      console.log(vm.runInContext('typeof ª', vm.createContext({})));
    })();
  `,
} satisfies ParityCase;
