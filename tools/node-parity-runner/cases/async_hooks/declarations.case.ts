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
    show('parameter', async function (g) { await 1; function g() { return arguments.length; } return g(1); });
  `,
};

export default c;
