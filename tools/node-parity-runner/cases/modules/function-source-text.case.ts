import type { ParityCase } from '../../src/types.ts';

/**
 * `toString()` of a module's functions is the source's text, byte for byte, though the loader rewrites
 * `import`, `import.meta` and `Function` in it; and code built from that text runs. The same functions
 * in a CommonJS and in an ES module, one of them with `ª` of its own. Declared: `import()` in text a
 * constructor other than `Function` in place compiles is refused by name (`function-constructor-passed`);
 * a source's own `ªmport(` and `ªunction` read as `import(` and `Function` in a text.
 */
const functions = String.raw`
  const list = {
    arrow: async () => (await import('node:path')).sep,
    spaced: async () => (await import /* a ( */ ('node:path')).sep,
    two: () => Promise.all([import("node:path"), import("node:url")]).then((all) => all.length),
    nested: async () => { const inner = async (name) => { const m = await import(name); return m.sep; }; return inner('node:path'); },
    async *generator() { yield (await import('node:path')).sep; },
    async method(name = 'node:path') { return (await import(name)).sep; },
    Class: class { #sep = import('node:path'); static async made() { return (await new this().#sep).sep; } },
    built: () => new Function('a', 'return a * 2')(4),
    called: () => Function('return 7')(),
    bare: () => new Function,
    reflected: () => Reflect.construct(Function, ['return 9'])(),
    both: () => new Function('return import("node:path")')().then((m) => m.sep),
    single: () => eval('import("node:path")').then((m) => m.sep),
    double: () => eval("import('node:path')").then((m) => m.sep),
    template: () => eval(${'`'}import('node:path')${'`'}).then((m) => m.sep),
    strings: () => ['import(', "Function", ${'`'}import.meta${'`'}, /import\(|Function/.source].join(),
    waits: async () => { try { await null; } catch { await 1; } return await import('node:path').then((m) => m.sep); },
  };
`;
const own = String.raw`
  const ª = 1, xª = 2, ªb = 3;
  const list = {
    names: async () => { const ªª = ª + xª + ªb; return [ªª, (await import('node:path')).sep].join(); },
    string: async () => ['ª', "ªª c", 'ª.r;', typeof (await import('node:path'))].join(),
    template: async () => ${'`'}ª ${'$'}{(await import('node:path')).sep} ªc${'`'},
    regexp: async () => [/ª+/u.source, /[ªº]/.test('ª'), typeof (await import('node:path'))].join(),
    built: () => new Function('return "ª"')(),
  };
`;
/** The loader's own names, taken: the module runs, the text shows two of them as the words they stand for. */
const words = String.raw`
  const ªmport = (value) => 'own ' + value, ªªmport = 1, ªunction = 3;
  const list = {
    called: async () => [ªmport(1), ªªmport, (await import('node:path')).sep].join(),
    built: () => new Function('return 2')() + ªunction,
    read: () => [ªmport].length + ªªmport,
  };
`;
const meta = String.raw`
  const metas = {
    url: () => import.meta.url.slice(-4),
    spaced: () => import . /* c */ meta . url.slice(-4),
    object: () => [typeof import.meta, Object.getPrototypeOf(import.meta), Object.keys(import.meta).join()].join(),
    member: () => import.meta.resolve('node:path'),
    written: () => { import.meta.own = 5; return import.meta.own; },
    seen: () => [import.meta.own, Object.keys(import.meta).join()].join(),
    arrow: () => (() => import.meta.url.slice(-4))(),
    evaluated: () => eval('import.meta.url'),
  };
`;

const c: ParityCase = {
  setup: {
    files: {
      'texts.cjs': `${functions} module.exports = list;`,
      'own.cjs': `${own} module.exports = list;`,
      'words.cjs': `${words} module.exports = list;`,
      'words.mjs': `${words} export default list;`,
      'texts.mjs': `${functions} export default list;`,
      'own.mjs': `${own} export default list;`,
      'meta.mjs': `${meta} export default metas;`,
    },
  },
  code: `
    const row = async (label, f) => {
      try { console.log(label, await f()); } catch (e) { console.log(label, e.name, e.message.split(' (')[0]); }
    };
    (async () => {
      const lists = {
        cjs: require('./texts.cjs'), 'cjs own': require('./own.cjs'),
        esm: (await import('./texts.mjs')).default, 'esm own': (await import('./own.mjs')).default,
        'cjs words': require('./words.cjs'), 'esm words': (await import('./words.mjs')).default,
        meta: (await import('./meta.mjs')).default,
      };
      const AsyncFunction = (async () => {}).constructor;
      for (const [kind, list] of Object.entries(lists)) {
        for (const [name, f] of Object.entries(list)) {
          const text = f.toString();
          console.log(kind, name, text);
          console.log(kind, name, 'one text', text === Function.prototype.toString.call(f), text === String(f), text === f + '');
          const run = (g) => (name === 'Class' ? g.made() : name === 'generator' ? g().next().then((r) => r.value) : g());
          await row(kind + ' ' + name + ' runs', async () => { const v = await run(f); return typeof v === 'function' ? v.name : v; });
          if (kind === 'meta' || kind.includes(' ')) continue;
          const expression = name === 'method' || name === 'generator' ? '({' + text + '}).' + name : '(' + text + ')';
          await row(kind + ' ' + name + ' built again', async () => { const v = await run(new Function('return ' + expression)()); return typeof v === 'function' ? v.name : v; });
          // As Vite's artichokie: its own importer in place of \`import\`.
          const local = expression.replace(/\\bimport\\s*\\(/g, '__local(');
          await row(kind + ' ' + name + ' in an async function', async () => { const v = await run(await new AsyncFunction('__local', 'return ' + local)((name) => import(name))); return typeof v === 'function' ? v.name : v; });
        }
      }
    })();
  `,
  nodeDeclared: (stdout) =>
    stdout
      .replace(
        /^((?:cjs|esm) (?:spaced in an async function|both built again)) \/$/gm,
        '$1 NotImplementedError Not implemented: module-loader.function-constructor-passed',
      )
      .replace(/^(?:cjs|esm) words (?:called|built) .*=>.*$/gm, (line) =>
        line.replace('ªmport(', 'import(').replace('ªunction', 'Function'),
      ),
};

export default c;
