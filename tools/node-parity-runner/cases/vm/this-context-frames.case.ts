import type { ParityCase } from '../../src/types.ts';

// A script of `runInThisContext` runs through `eval` here, where V8 names every nameless function `eval`
// and gives no file name; in Node it is a script of its own. Code it gives to `eval` stays `eval` code;
// the place of that call in the script is not known here (compat `modules.md`), so it is cut in both.
// Node's `displayErrors` lines before the stack (a compat ❌ too) are passed over: frames only.
export default {
  code: `
    const vm = require('node:vm');
    const text = (id) => [
      'var at = (f, self) => { try { f.call(self) } catch (e) { return e } };',
      '[at(() => { nope }, {}), at(function () { nope }, {}), at(function named() { nope }), at(() => [1].map(() => { nope })),',
      ' at(() => new (class K { constructor() { nope } })()), at(() => { const o = { k() { nope } }; o.k() }), at(() => { nope }), at(() => (0, eval)("nope // ' + id + '")),',
      ' (() => { try { nope } catch (e) { return e } })()]',
    ].join('\\n');
    let id = 0;
    const ways = {
      runInThisContext: (o) => vm.runInThisContext(text(id++), o),
      Script: (o) => new vm.Script(text(id++), o).runInThisContext(),
      runInNewContext: (o) => vm.runInNewContext(text(id++), { eval }, o),
      compileFunction: (o) => vm.compileFunction(text(id++).replace('\\n[', '\\nreturn ['), [], o)(),
    };
    const files = [undefined, {}, { filename: '/v/a.js' }, { filename: '/v/a b.js' }, { filename: '' }, { filename: '/v/c.js', lineOffset: 3, columnOffset: -20 }];
    for (const [way, run] of Object.entries(ways))
      for (const options of files) {
        console.log(way, JSON.stringify(options));
        for (const e of run(options)) console.log('  ', e.stack.split('\\n')[1].replace(':3:143), <', '), <'));
        try { way === 'compileFunction' ? vm.compileFunction('nope', [], options)() : way === 'runInThisContext' ? vm.runInThisContext(' nope', options) : way === 'Script' ? new vm.Script(' nope', options).runInThisContext() : vm.runInNewContext(' nope', {}, options); }
        catch (e) { console.log('  top', e.stack.split('\\n').find((l) => l.startsWith('    at '))); }
      }
    // One name, several texts, and one of them again: each run has its own offsets.
    vm.runInThisContext('0', '/v/same.js');
    for (const offsets of [{}, { lineOffset: 3 }, {}, { columnOffset: 5 }, { lineOffset: 3 }, {}])
      for (const again of ['(() => new Error())()', '\\n (() => new Error())()'])
        for (const filename of ['/v/same.js', '/v/other.js', undefined])
          console.log(JSON.stringify(offsets), vm.runInThisContext(again, { filename, ...offsets }).stack.split('\\n')[1]);
    const shapes = [
      '(() => new Error())()',
      '({ m: () => new Error() }).m()',
      '[1].map(function () { return new Error() })[0]',
      '[1].map(() => new Error())[0]',
      '({ eval() { return new Error() } }).eval()',
      '(function eval() { return new Error() })()',
      'new (class K { constructor() { this.e = new Error() } })().e',
      '(function () { return new Error() }).call(new Proxy({}, {}))',
      '(0, eval)("new Error()")',
      '(() => eval("(() => new Error())()"))()',
      'new Error()\\n//# sourceURL=/own/name.js',
      '(() => new Error())()\\n//# sourceURL=/own/name.js',
    ];
    const names = ['isEval', 'getFileName', 'getScriptNameOrSourceURL', 'getEvalOrigin', 'getFunctionName', 'getMethodName', 'getTypeName', 'isToplevel', 'isConstructor', 'getLineNumber', 'getColumnNumber', 'getEnclosingLineNumber', 'getEnclosingColumnNumber', 'toString'];
    const native = Error.prepareStackTrace;
    // As source-map-support and test runners read a frame.
    Error.prepareStackTrace = (e, trace) => trace;
    for (const options of files)
      for (const shape of shapes) {
        // Text \`eval\` has met may keep the origin it had there, as long as V8's cache holds it: each run has its own.
        const text = shape.replace('")', ' // ' + id++ + '")');
        const [site] = vm.runInThisContext(text, options).stack;
        console.log(JSON.stringify(options), JSON.stringify(shape));
        console.log('  ', names.map((name) => String(site[name]()).replace(name === 'getEvalOrigin' ? /:\\d+:\\d+\\)$/ : /:\\d+:\\d+\\)(?=, <)/, ')')).join(' | '));
      }
    Error.prepareStackTrace = native;
  `,
} satisfies ParityCase;
