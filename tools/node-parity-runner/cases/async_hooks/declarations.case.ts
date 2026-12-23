import type { ParityCase } from '../../src/types.ts';

// The rewrite puts a body in a block: what its functions declare stays the function's own.
const c: ParityCase = {
  code: `
    const show = (name, f) => f().then((v) => console.log(name, v), (e) => console.log(name, String(e)));
    show('in a block', async () => { function g() { return 1; } await 1; if (true) { function g() { return 2; } } return g(); });
    show('in an if', async () => { function g() { return 1; } await 1; if (true) function g() { return 2; } return g(); });
    show('in a switch', async () => { function g() { return 1; } await 1; switch (1) { case 1: function g() { return 2; } } return g(); });
    show('alone in a block', async () => { await 1; const before = typeof g; { function g() { return 2; } } return before + g(); });
    show('var of eval', async () => { await 1; function g() { return 1; } eval('var g = () => 2'); return g(); });
    show('function of eval', async () => { await 1; function g() { return 1; } eval('function g() { return 2; }'); return g(); });
    show('twice', async () => { await 1; function g() { return 1; } function g() { return 2; } return g(); });
    show('var', async () => { await 1; function g() { return 1; } var g; return g(); });
    const all = async (it) => { const out = []; for await (const x of it) out.push(x); return out.join(); };
    show('yield, an array below', () => all((async function* () {
      yield
      [1, 2].forEach((n) => console.log('below', n))
      const a = yield
      [3].forEach((n) => console.log('below', a, n))
      if (a) yield
      else yield
      (() => console.log('below, called'))()
      yield
      /x/.test('x')
      yield
      \`text\`
      yield
      +1
      for (var i = yield; i;) break
      return yield
      [4].forEach((n) => console.log('never', n))
    })()));
    show('parameter', async function (g) { await 1; function g() { return arguments.length; } return g(1); });
  `,
};

export default c;
