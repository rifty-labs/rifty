const { registerHooks } = require('node:module');
const { copyFileSync } = require('node:fs');
const got = async (name, fn) => {
  try {
    console.log(name, JSON.stringify(await fn()));
  } catch (e) {
    console.log(name, e.name, e.code, e.message.split('\n')[0].replaceAll(process.cwd(), '~'));
  }
};
const once = async (name, hooks, fn) => {
  let h;
  try {
    h = registerHooks(hooks);
  } catch (e) {
    console.log(name, e.name, e.code, e.message);
    return;
  }
  await got(name, fn);
  h.deregister();
};
let n = 0;
// A file of its own each time: rifty keeps one instance of a file, whatever its query.
const imp = async () => {
  const f = `./copy${n++}.f.cjs`;
  copyFileSync('f.cjs', f);
  return (await import(f)).default;
};
const req = () => {
  delete require.cache[require.resolve('./f.cjs')];
  return require('./f.cjs');
};
(async () => {
  const log = [];
  const hook = (tag) => ({
    resolve(s, c, next) {
      log.push(`${tag} in ${c.mark ?? ''}`);
      const r = next(s, { mark: tag });
      log.push(`${tag} out`);
      return r;
    },
    load(u, c, next) {
      log.push(`${tag} load ${c.mark ?? ''}`);
      return next(u, { ...c, mark: tag });
    },
  });
  const [a, b] = [registerHooks(hook('a')), registerHooks(hook('b'))];
  await got('chain', imp);
  a.deregister();
  await got('chain', req);
  b.deregister();
  console.log(log.join('; '));
  for (const go of [imp, req]) {
    const w = go === imp ? 'import' : 'require';
    await once(`${w} no short resolve`, { resolve: () => ({ url: 'file:///x' }) }, go);
    await once(`${w} no short load`, { load: () => ({ format: 'commonjs', source: '' }) }, go);
    await once(`${w} url`, { resolve: () => ({ url: 1, shortCircuit: true }) }, go);
    await once(`${w} bad url`, { resolve: () => ({ url: 'nope', shortCircuit: true }) }, go);
    await once(`${w} format`, { resolve: (s, c, x) => ({ ...x(s, c), format: 5 }) }, go);
    await once(
      `${w} source`,
      { load: () => ({ format: 'commonjs', source: 5, shortCircuit: true }) },
      go,
    );
    await once(
      `${w} null source`,
      { load: () => ({ format: 'commonjs', source: null, shortCircuit: true }) },
      go,
    );
    await once(
      `${w} load format`,
      { load: () => ({ format: 5, source: '', shortCircuit: true }) },
      go,
    );
    await once(
      `${w} unknown format`,
      { load: () => ({ format: 'zig', source: 'module.exports=1', shortCircuit: true }) },
      go,
    );
    await once(`${w} undefined`, { resolve: () => undefined }, go);
    await once(
      `${w} throws`,
      {
        resolve: () => {
          throw new RangeError('mine');
        },
      },
      go,
    );
    await once(
      `${w} source changed`,
      {
        load: (u, c, x) => {
          const r = x(u, c);
          return { ...r, source: String(r.source).replace('f', 'g') };
        },
      },
      go,
    );
    await once(
      `${w} source changed in place`,
      {
        load: (u, c, x) => {
          const r = x(u, c);
          r.source = String(r.source).replace('f', 'h');
          return r;
        },
      },
      go,
    );
    await once(
      `${w} to esm`,
      {
        load: () => ({
          format: 'module',
          source: 'export default 7; export const url = import.meta.url.length > 9;',
          shortCircuit: true,
        }),
      },
      go,
    );
    await once(
      `${w} redirect`,
      { resolve: (s, c, x) => x(s.replace(/[^/]*f.cjs/, 't.js'), c) },
      go,
    );
    await once(
      `${w} missing file`,
      {
        resolve: (s, c, x) =>
          s.includes('f.cjs') ? { url: 'file:///none/such.cjs', shortCircuit: true } : x(s, c),
        load: (u, c, x) =>
          u.includes('such')
            ? { format: 'commonjs', source: 'module.exports = __filename', shortCircuit: true }
            : x(u, c),
      },
      go,
    );
  }
  await once(
    'conditions import',
    { resolve: (s, c, x) => x(s, { ...c, conditions: ['custom'] }) },
    async () => (await import('dual')).default,
  );
  await once(
    'conditions require',
    { resolve: (s, c, x) => x(s, { ...c, conditions: ['custom'] }) },
    () => require('dual'),
  );
  await once(
    'parentURL',
    { resolve: (s, c, x) => x(s, { ...c, parentURL: 'file:///none/x.mjs' }) },
    () =>
      import('dual').then(
        () => 'found',
        () => 'not found',
      ),
  );
  await once(
    'builtin replaced',
    {
      load: (u, c, x) =>
        u === 'node:zlib'
          ? {
              format: 'module',
              source: 'export default "z"; export const v = 1;',
              shortCircuit: true,
            }
          : x(u, c),
    },
    async () => Object.keys(await import('node:zlib')),
  );
  await once(
    'builtin replaced require',
    {
      load: (u, c, x) =>
        u === 'node:tty'
          ? { format: 'commonjs', source: 'module.exports = "t"', shortCircuit: true }
          : x(u, c),
    },
    () => [require('node:tty'), require('node:tty')],
  );
  await once('not function', { resolve: 5 }, imp);
  await once('null hooks', null, imp);
  await got('empty', () => {
    const h = registerHooks({});
    return [
      Object.keys(h),
      Object.isFrozen(h),
      h.constructor.name,
      h.deregister() === undefined,
      h.deregister() === undefined,
      typeof registerHooks,
      registerHooks.length,
      registerHooks.name,
    ];
  });
})();
