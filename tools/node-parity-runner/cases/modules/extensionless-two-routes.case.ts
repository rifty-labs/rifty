import type { ParityCase } from '../../src/types.ts';

/**
 * One extensionless file reached by two routes, as a class: order × package scope × syntax. Each
 * cell: how often the file ran, what each access got, and whether a repeat of the first route is
 * the first one's value. Node 24.16.0: `import` and `require` formats differ per scope
 * (`extensionless-file-format`); the load cache answers an import after `require(esm)`.
 */
const SYNTAX = {
  esm: (name: string) =>
    `globalThis.ev.${name} = (globalThis.ev.${name} || 0) + 1;\nexport const k = 1;\n`,
  cjs: (name: string) =>
    `globalThis.ev.${name} = (globalThis.ev.${name} || 0) + 1;\nmodule.exports = { k: 1 };\n`,
  ambiguous: (name: string) => `globalThis.ev.${name} = (globalThis.ev.${name} || 0) + 1;\n`,
};
const SCOPES = { module: '{"type":"module"}', commonjs: '{"type":"commonjs"}', typeless: '{}' };
// si: static import (an .mjs edge), then require, then import(); ri: require, import(), require;
// di: import(), require, import().
const ORDERS = ['si', 'ri', 'di'] as const;

const files: Record<string, string> = {};
for (const [scope, pkg] of Object.entries(SCOPES)) {
  files[`${scope}/package.json`] = pkg;
  for (const [syntax, text] of Object.entries(SYNTAX)) {
    for (const order of ORDERS) {
      const name = `${scope}_${order}_${syntax}`;
      files[`${scope}/${order}-${syntax}`] = text(name);
    }
    files[`${scope}/wrap-${syntax}.mjs`] =
      `import * as ns from './si-${syntax}';\nexport { ns };\n`;
  }
}

const c: ParityCase = {
  kind: 'esm',
  setup: { files },
  code: `
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    globalThis.ev = {};
    const show = (v) =>
      Object.prototype.toString.call(v) + ' ' + JSON.stringify(Object.keys(v));
    const attempt = async (f) => {
      try { return { value: await f() }; }
      catch (error) { return { error: (error && (error.code || error.name)) + '' }; }
    };
    const text = (r) => ('error' in r ? r.error : show(r.value));
    for (const scope of ['module', 'commonjs', 'typeless']) {
      for (const syntax of ['esm', 'cjs', 'ambiguous']) {
        for (const order of ['si', 'ri', 'di']) {
          const path = './' + scope + '/' + order + '-' + syntax;
          const imp = () => import(path);
          const req = () => require(path);
          const steps =
            order === 'si'
              ? [async () => (await import('./' + scope + '/wrap-' + syntax + '.mjs')).ns, req, imp]
              : order === 'ri' ? [req, imp, req] : [imp, req, imp];
          const [a, b, again] = [await attempt(steps[0]), await attempt(steps[1]), await attempt(steps[2])];
          const same = (x, y) => ('value' in x && 'value' in y ? String(x.value === y.value) : '-');
          console.log(
            scope + ' ' + syntax + ' ' + order + ': runs ' + (globalThis.ev[scope + '_' + order + '_' + syntax] ?? 0) +
              ' | ' + text(a) + ' | ' + text(b) + ' | ' + text(again) + ' | again ' + same(a, again) + ' | first=second ' + same(a, b),
          );
        }
      }
    }
  `,
  expected: [
    'module esm si: runs 1 | [object Module] ["k"] | [object Module] ["k"] | [object Module] ["k"] | again true | first=second true',
    'module esm ri: runs 1 | [object Module] ["k"] | [object Module] ["k"] | [object Module] ["k"] | again true | first=second true',
    'module esm di: runs 1 | [object Module] ["k"] | [object Module] ["k"] | [object Module] ["k"] | again true | first=second true',
    'module cjs si: runs 2 | ReferenceError | [object Object] ["k"] | ReferenceError | again - | first=second -',
    'module cjs ri: runs 2 | [object Object] ["k"] | ReferenceError | [object Object] ["k"] | again true | first=second -',
    'module cjs di: runs 2 | ReferenceError | [object Object] ["k"] | ReferenceError | again - | first=second -',
    'module ambiguous si: runs 2 | [object Module] [] | [object Object] [] | [object Module] [] | again true | first=second false',
    'module ambiguous ri: runs 2 | [object Object] [] | [object Module] [] | [object Object] [] | again true | first=second false',
    'module ambiguous di: runs 2 | [object Module] [] | [object Object] [] | [object Module] [] | again true | first=second false',
    'commonjs esm si: runs 1 | ERR_LEXER_ESM_SYNTAX | [object Module] ["k"] | [object Module] ["k"] | again - | first=second -',
    'commonjs esm ri: runs 1 | [object Module] ["k"] | [object Module] ["k"] | [object Module] ["k"] | again true | first=second true',
    'commonjs esm di: runs 1 | ERR_REQUIRE_CYCLE_MODULE | [object Module] ["k"] | [object Module] ["k"] | again - | first=second -',
    'commonjs cjs si: runs 1 | [object Module] ["default","module.exports"] | [object Object] ["k"] | [object Module] ["default","module.exports"] | again true | first=second false',
    'commonjs cjs ri: runs 1 | [object Object] ["k"] | [object Module] ["default","module.exports"] | [object Object] ["k"] | again true | first=second false',
    'commonjs cjs di: runs 1 | [object Module] ["default","module.exports"] | [object Object] ["k"] | [object Module] ["default","module.exports"] | again true | first=second false',
    'commonjs ambiguous si: runs 1 | [object Module] ["default","module.exports"] | [object Object] [] | [object Module] ["default","module.exports"] | again true | first=second false',
    'commonjs ambiguous ri: runs 1 | [object Object] [] | [object Module] ["default","module.exports"] | [object Object] [] | again true | first=second false',
    'commonjs ambiguous di: runs 1 | [object Module] ["default","module.exports"] | [object Object] [] | [object Module] ["default","module.exports"] | again true | first=second false',
    'typeless esm si: runs 1 | [object Module] ["k"] | [object Module] ["k"] | [object Module] ["k"] | again true | first=second true',
    'typeless esm ri: runs 1 | [object Module] ["k"] | [object Module] ["k"] | [object Module] ["k"] | again true | first=second true',
    'typeless esm di: runs 1 | [object Module] ["k"] | [object Module] ["k"] | [object Module] ["k"] | again true | first=second true',
    'typeless cjs si: runs 1 | [object Module] ["default","module.exports"] | [object Object] ["k"] | [object Module] ["default","module.exports"] | again true | first=second false',
    'typeless cjs ri: runs 1 | [object Object] ["k"] | [object Module] ["default","module.exports"] | [object Object] ["k"] | again true | first=second false',
    'typeless cjs di: runs 1 | [object Module] ["default","module.exports"] | [object Object] ["k"] | [object Module] ["default","module.exports"] | again true | first=second false',
    'typeless ambiguous si: runs 1 | [object Module] ["default","module.exports"] | [object Object] [] | [object Module] ["default","module.exports"] | again true | first=second false',
    'typeless ambiguous ri: runs 1 | [object Object] [] | [object Module] ["default","module.exports"] | [object Object] [] | again true | first=second false',
    'typeless ambiguous di: runs 1 | [object Module] ["default","module.exports"] | [object Object] [] | [object Module] ["default","module.exports"] | again true | first=second false',
    '',
  ].join('\n'),
  // Declared (Node's side; owner backlog runtime-js/esm-loader-node-divergences, compat modules.md
  // "ES module resolution and shapes Node differs on"): an ESM-syntax file under "commonjs" imported
  // first. Node: import reads "commonjs", its CommonJS loader detects ESM and require()s the file
  // mid-load — ERR_REQUIRE_CYCLE_MODULE, nothing runs, a later require rethrows it. rifty runs the
  // ES module once, the import fails (a static edge: the CommonJS lexer), a later require and import
  // get it.
  nodeDeclared: (stdout) =>
    stdout
      .replace(
        'commonjs esm si: runs 0 | ERR_REQUIRE_CYCLE_MODULE | ERR_REQUIRE_CYCLE_MODULE | ERR_REQUIRE_CYCLE_MODULE |',
        'commonjs esm si: runs 1 | ERR_LEXER_ESM_SYNTAX | [object Module] ["k"] | [object Module] ["k"] |',
      )
      .replace(
        'commonjs esm di: runs 0 | ERR_REQUIRE_CYCLE_MODULE | ERR_REQUIRE_CYCLE_MODULE | ERR_REQUIRE_CYCLE_MODULE |',
        'commonjs esm di: runs 1 | ERR_REQUIRE_CYCLE_MODULE | [object Module] ["k"] | [object Module] ["k"] |',
      ),
};

export default c;
