import type { ParityCase } from '../../src/types.ts';

// A function that catches the overflow of its own recursion settles as in Node: at the depth where the
// stack is full nothing rifty adds may need more of it. First without a store, before anything
// suspended, then with one.
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 30000,
  code: `
    const forms = {
      'caught': async function walk(n) { try { return walk(n + 1); } catch (e) { return 1; } await 0; },
      'no name': async function walk(n) { try { return walk(n + 1); } catch { return 1; } await 0; },
      'finally': async function walk(n) { try { try { return walk(n + 1); } finally { n = 0; } } catch { return 1; } await 0; },
      'finally jumps': async function walk(n) { while (n) try { return walk(n + 1); } finally { break; } return 1; await 0; },
      'loop': async function walk(n) { try { for (const x of [1]) return walk(n + 1); } catch { return 1; } await 0; },
      'arrow': (() => { const walk = async (n) => { try { return walk(n + 1); } catch { return 1; } await 0; }; return walk; })(),
      'awaits': async function walk(n) { try { return await walk(n + 1); } catch { return 1; } },
    };
    const from = (depth, fn) => (depth === 0 ? fn() : from(depth - 1, fn));
    const all = async (when) => {
      for (const [name, walk] of Object.entries(forms)) {
        const got = new Set();
        for (let i = 0; i < 12; i++) await from(i * 3, () => walk(1)).then((v) => got.add(v), (e) => got.add(e.name));
        console.log(when, name, [...got].join());
      }
    };
    all('without a store').then(() => {
      const als = new (require('async_hooks').AsyncLocalStorage)();
      return als.run({}, () => all('with one'));
    });
  `,
};

export default c;
