(async () => {
  const m = async (n, f) => {
    const a = [];
    for (let k = 0; k < 7; k++) {
      const t = performance.now();
      await f();
      a.push(performance.now() - t);
    }
    a.sort((x, y) => x - y);
    console.log(n, 'ms', a[3].toFixed(1));
  };
  await m('await-tick 1e4', async () => {
    for (let i = 0; i < 1e4; i++) await new Promise((r) => process.nextTick(r));
  });
  await m(
    'ticks 1e5',
    () =>
      new Promise((r) => {
        let n = 0;
        const f = () => (++n < 1e5 ? process.nextTick(f) : r());
        f();
      }),
  );
  await m('await 1e5', async () => {
    for (let i = 0; i < 1e5; i++) await i;
  });
  const { Readable } = require('node:stream');
  await m('for await Readable 2e4', async () => {
    for await (const _x of Readable.from(Array.from({ length: 2e4 }, (_, i) => ({ i }))));
  });
  const { PassThrough } = require('node:stream');
  await m(
    'transform objects 2e4',
    () =>
      new Promise((r) => {
        const p = new PassThrough({ objectMode: true });
        Readable.from(Array.from({ length: 2e4 }, (_, i) => ({ i })))
          .pipe(p)
          .on('data', () => {})
          .on('end', r);
      }),
  );
})();
