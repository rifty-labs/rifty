// One more level: a module function's text -> direct eval / new Function / (0, eval) / vm -> inside it an eval, a Function or import().
// Writes levels.jobs.json. Each cell: value, or the error; a timer holds the process, so a silent end is not hidden as one: `pending`.
import { writeFileSync } from 'node:fs';
const specs: Record<string, string> = {
  rel: './d.mjs',
  node: 'node:path',
  data: 'data:text/javascript,export default 1',
};
const q = JSON.stringify;
const inner: Record<string, (s: string) => string> = {
  import: (s) => `import('${s}')`,
  'import tpl': (s) => `import(\`\${'${s}'}\`)`,
  'nested fn': (s) => `(() => import('${s}'))()`,
  'eval "': (s) => `eval("import('${s}')")`,
  "eval '": (s) => `eval('import("${s}")')`,
  'eval `': (s) => `eval(\`import('${s}')\`)`,
  'eval joined': (s) => `eval("import(" + "'${s}')")`,
  'eval fn': (s) => `eval("(() => import('${s}'))()")`,
  'eval composed': (s) => `eval(["import('${s}')"][0])`,
  'eval composed tpl': (s) => `eval(\`import(\${${q(q(s))}})\`)`,
  'eval eval': (s) => `eval(${q(`eval(${q(`import('${s}')`)})`)})`,
  'eval import in fn text': (s) => `eval(String(() => import('${s}')))()`,
  '(0, eval)': (s) => `(0, eval)("import('${s}')")`,
  'eval?.': (s) => `eval?.("import('${s}')")`,
  'new Function': (s) => `new Function("return import('${s}')")()`,
  'Function()': (s) => `Function("return import('${s}')")()`,
  'Function.call': (s) => `Function.call(null, "return import('${s}')")()`,
  'new Function tpl': (s) => `new Function(\`return import('${s}')\`)()`,
  'new Function eval': (s) => `new Function(${q(`return eval(${q(`import('${s}')`)})`)})()`,
  'eval new Function': (s) => `eval(${q(`new Function(${q(`return import('${s}')`)})()`)})`,
  AsyncFunction: (s) => `new (async () => {}).constructor("return import('${s}')")()`,
};
const plain: Record<string, string> = {
  'Function no import': `new Function('return 7')()`,
  'eval Function no import': `eval("new Function('return 7')()")`,
  'Function()': `Function('return 7')()`,
  instanceof: '(() => 1) instanceof Function',
};
const forms: Record<string, [(b: string) => string, (t: string) => string]> = {
  arrow: [(b) => `() => ${b}`, (t) => `(${t})()`],
  async: [(b) => `async () => { const r = await ${b}; return r; }`, (t) => `(${t})()`],
  function: [(b) => `function () { return ${b}; }`, (t) => `(${t})()`],
  class: [(b) => `class { static m() { return ${b}; } }`, (t) => `(${t}).m()`],
  closure: [(b) => `() => { const g = () => ${b}; return g(); }`, (t) => `(${t})()`],
};
const q2 = (w: (t: string) => string) => {
  const [a, b] = w('\0').split('\0');
  return `${q(a)} + String(f) + ${q(b)}`;
};
const uses: Record<string, (w: (t: string) => string) => string> = {
  itself: (w) => w('f'),
  eval: (w) => `eval(${q2(w)})`,
  'eval var': (w) => `(() => { const t = ${q2(w)}; return eval(t); })()`,
  'new Function': (w) => `new Function('return ' + ${q2(w)})()`,
  '(0, eval)': (w) => `(0, eval)(${q2(w)})`,
  vm: (w) => `vm.runInThisContext(${q2(w)})`,
  'eval twice': (w) => `eval('eval(' + JSON.stringify(${q2(w)}) + ')')`,
};
const cells: string[] = [];
for (const [f, [mk, call]] of Object.entries(forms)) {
  const add = (i: string, s: string, code: string) => {
    for (const [u, use] of Object.entries(uses))
      cells.push(
        `[${q(`${u} / ${f} / ${i} / ${s}`)}, () => { const f = ${mk(code)}; return ${use(call)}; }]`,
      );
  };
  for (const [i, c] of Object.entries(inner))
    for (const [s, v] of Object.entries(specs)) add(i, s, c(v));
  for (const [i, c] of Object.entries(plain)) add(i, '-', c);
}
const list = `[\n${cells.join(',\n')}\n]`;
const main = `
const hold = setInterval(() => {}, 50);
const show = (v) => typeof v === 'object' && v !== null && 'default' in v ? (typeof v.default === 'object' ? 'module' : String(v.default)) : typeof v + ' ' + String(v);
const wait = (p) => Promise.race([p, new Promise((r) => setTimeout(r, 4000, { default: 'pending' }))]);
(async () => { for (const [k, rows] of [['cjs', require('./c.cjs')], ['esm', (await import('./m.mjs')).default]]) {
  const out = await Promise.all(rows.map(async ([n, run]) => { let v; try { v = show(await wait(run())); } catch (e) { v = e.name + ' ' + (e.code ?? '') + ' ' + String(e.message).split('\\n')[0].replace(/https?:[^ ]*/g, 'URL').replace(/['"(]?[/]\\S*[/]/g, '/').slice(0, 90); } return k + ' / ' + n + '\\t' + v; }));
  for (const l of out) console.log(l);
} clearInterval(hold); process.exit(0); })();`;
const files = {
  'd.mjs': "export default 'D';\n",
  'c.cjs': `const vm = require('node:vm');\nmodule.exports = ${list};`,
  'm.mjs': `import vm from 'node:vm';\nexport default ${list};`,
  'main.cjs': main,
};
writeFileSync(process.argv[2], JSON.stringify({ levels: files }));
console.log(cells.length * 2, 'cells');
