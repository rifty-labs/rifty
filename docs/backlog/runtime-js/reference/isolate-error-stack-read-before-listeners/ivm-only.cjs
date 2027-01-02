// node --no-node-snapshot ivm-only.cjs <isolated-vm dir>: who reads a rejection reason's `stack`, with no rifty code loaded.
const ivm = require(process.argv[2]);
(async () => {
  const iso = new ivm.Isolate({
    onUnhandledRejection: (r) =>
      console.log(
        'host got:',
        r.stack.split('\n')[0],
        '| own stack:',
        typeof Object.getOwnPropertyDescriptor(r, 'stack')?.value,
      ),
  });
  const ctx = await iso.createContext();
  await ctx.global.set('log', (...a) => console.log('guest:', ...a));
  const run = async (label, code) => {
    console.log('--', label);
    await (await iso.compileScript(code)).run(ctx);
    await new Promise((r) => setTimeout(r, 50));
  };
  await run(
    'getter on the reason',
    `var g = new Error('x'); Object.defineProperty(g, 'stack', { configurable: true, get() { log('stack getter ran'); return 'S'; } }); Promise.reject(g); 0`,
  );
  await run('message changed after', `var e = new Error('initial'); Promise.reject(e); 0`);
  await run('then', `e.message = 'updated'; log(e.stack.split('\\n')[0]); 0`);
  await run(
    'control, never rejected',
    `var c = new Error('initial'); c.message = 'updated'; log(c.stack.split('\\n')[0]); 0`,
  );
  iso.dispose();
})();
