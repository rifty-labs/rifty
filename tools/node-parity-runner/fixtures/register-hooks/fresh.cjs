const { registerHooks } = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const clean = (s) => String(s).split('\n')[0].replaceAll(__dirname, '~');
const got = async (name, fn) => {
  try {
    console.log(name, JSON.stringify(sorted(await fn())));
  } catch (e) {
    console.log(name, e.name, e.code, clean(e.message));
  }
};
const sorted = (v) =>
  v && Object.getPrototypeOf(v) === Object.prototype
    ? Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, v[k]]),
      )
    : v;
let n = 0;
const fresh = (text, ext) => {
  const f = `./fresh${n++}.${ext}`;
  fs.writeFileSync(path.join(__dirname, f), text);
  return f;
};
const once = async (name, text, ext, hooks) => {
  for (const kind of ['import', 'require']) {
    const f = fresh(text, ext);
    const h = registerHooks(hooks);
    await got(`${kind} ${name}`, async () => {
      const m =
        kind === 'import'
          ? await import(f, name.includes('json') ? { with: { type: 'json' } } : undefined)
          : require(f);
      return kind === 'import' ? { ...m, ...(name.includes('json') && { v: undefined }) } : m;
    });
    h.deregister();
  }
};
(async () => {
  const cjs =
    "exports.v = 'f'; exports.r = typeof require('os').EOL; exports.m = module.id === __filename; exports.p = [typeof module.parent, module.paths.length > 1, module.loaded];";
  const edit = (fn) => ({ load: (u, c, x) => (u.startsWith('node:') ? x(u, c) : fn(x(u, c))) });
  await once(
    'spread source',
    cjs,
    'cjs',
    edit((r) => ({ ...r, source: String(r.source).replace("'f'", "'g'") })),
  );
  await once(
    'in place source',
    cjs,
    'cjs',
    edit((r) => {
      r.source = String(r.source).replace("'f'", "'h'");
      return r;
    }),
  );
  await once(
    'new object',
    cjs,
    'cjs',
    edit((r) => ({ format: 'commonjs', source: String(r.source).replace("'f'", "'i'") })),
  );
  await once(
    'null source',
    cjs,
    'cjs',
    edit(() => ({ format: 'commonjs', source: null })),
  );
  await once(
    'added name',
    cjs,
    'cjs',
    edit((r) => ({ format: 'commonjs', source: `${r.source}; exports.added = 1;` })),
  );
  await once(
    'added name reload',
    cjs,
    'cjs',
    edit((r) => ({ ...r, source: `${r.source}; exports.added = 1;` })),
  );
  await once(
    'cjs to esm',
    cjs,
    'cjs',
    edit(() => ({
      format: 'module',
      source: 'export const v = Object.keys(import.meta).join(); ',
    })),
  );
  await once(
    'esm to cjs',
    'export const v = 1;',
    'mjs',
    edit(() => ({ format: 'commonjs', source: 'exports.v = 2;' })),
  );
  await once('vue', '<template/>', 'vue', {
    resolve: (s, c, x) => {
      const r = x(s, c);
      return { ...r, format: 'module' };
    },
    load: (u, c, x) => {
      const r = x(u, c);
      return {
        ...r,
        source: `export const v = [${JSON.stringify(c.format)}, ${JSON.stringify(String(r.source))}];`,
      };
    },
  });
  await once('unknown', 'x', 'vue', { load: (u, c, x) => x(u, c) });
  await once(
    'shebang',
    '#!/x\nexports.v = 1;',
    'cjs',
    edit((r) => r),
  );
  await once(
    'js commonjs',
    cjs,
    'js',
    edit((r) => r),
  );
  await once(
    'js module',
    'export const v = 1;',
    'js',
    edit((r) => r),
  );
  await once(
    'js format undefined',
    'export const v = 1;',
    'js',
    edit((r) => ({ source: r.source, shortCircuit: true })),
  );
  await once(
    'ts',
    'export const v: number = 1;',
    'ts',
    edit((r) => r),
  );
  await once(
    'ts cjs',
    'const v: number = 1; exports.v = v;',
    'ts',
    edit((r) => r),
  );
  await once(
    'ts to js',
    'enum A { B = 5 } export const v = A.B;',
    'ts',
    edit(() => ({ format: 'module', source: 'export const v = 5;' })),
  );
  await once(
    'bom',
    '\ufeffexports.v = 1;',
    'cjs',
    edit((r) => r),
  );
  await once(
    'shebang esm',
    '#!/x\nexport const v = 1;',
    'mjs',
    edit((r) => r),
  );
  await once(
    'json',
    '\ufeff{"v":1}',
    'json',
    edit((r) => ({ ...r, source: String(r.source).replace('1', '2') })),
  );
  await once('resolve format json', '{"v":4}', 'dat', {
    resolve: (s, c, x) => ({ ...x(s, c), format: 'json' }),
  });
  await once(
    'typed array',
    cjs,
    'cjs',
    edit((r) => ({ format: 'commonjs', source: new TextEncoder().encode('exports.v = "u8"') })),
  );
  await once(
    'array buffer',
    cjs,
    'mjs',
    edit((r) => ({
      format: 'module',
      source: new TextEncoder().encode('export const v = "ab"').buffer,
    })),
  );
  // the unhooked state
  const f = fresh('exports.v = 1;', 'cjs');
  const g = fresh('export const v = 1;', 'mjs');
  const a = require(f);
  const b = await import(g);
  const e = await import(f);
  const k = require(g);
  const log = [];
  const h = registerHooks({
    resolve: (s, c, x) => {
      log.push(`R ${clean(s)}`);
      return x(s, c);
    },
    load: (u, c, x) => {
      log.push(`L ${clean(u).replace(/.*\//, '')}`);
      return x(u, c);
    },
  });
  log.push(a === require(f), b === (await import(g)), e === (await import(f)), k === require(g));
  log.push(
    'q',
    (await import(`${f}?q`)).default === a,
    require.resolve(f).endsWith('cjs'),
    module.require(f) === a,
  );
  log.push(typeof require('dual'), require('node:module').createRequire(__filename)('dual'));
  console.log(log.join(', '));
  h.deregister();
})();
