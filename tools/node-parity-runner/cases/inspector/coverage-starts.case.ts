export default {
  code: `
const vm = require('vm'); const { Session } = require('inspector');
const s = new Session(); s.connect(); s.post('Profiler.enable');
const start = () => s.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
const take = (file) => s.post('Profiler.takePreciseCoverage', (_, { result }) => {
  console.log(file, ...result.filter(({ url }) => url === file).flatMap(({ functions }) => functions.map(({ functionName, isBlockCoverage, ranges }) =>
    [functionName, isBlockCoverage, ...ranges.map(({ startOffset, endOffset, count }) => startOffset + '-' + endOffset + ':' + count)].join())));
});
const run = (file, source) => vm.runInThisContext(source, { filename: file });
const F = 'function f(n) { if (n) return 1; return 0; } f';
let f;
start(); f = run('a', F); f(1); f(1); start(); take('a'); take('a');
f = run('b', F); f(1); start(); f(0); take('b'); f(1); take('b');
f = run('c', F); start(); take('c');
f = run('d', F); f(1); take('d'); f(1); start(); take('d'); f(1); take('d');
run('e', 'function f(n) { return n } function g(n) { return n ? 1 : 2 } f(1); g(1)'); start(); take('e');
run('g', 'function f(n) { return n } f(1); if (f(1)) 1; else 2;'); start(); take('g');
s.post('Profiler.stopPreciseCoverage');
start(); run('h', F)(1); take('h');
for (const [file, body] of [['i', '// hello'], ['j', ''], ['k', ';;'], ['l', '/* a */ '], ['m', 'function q() {}'], ['n', '"use strict"']]) {
  const made = vm.compileFunction(body, [], { filename: file }); take(file); made(); made(); take(file); made(); take(file);
}
for (const [file, body] of [['o', '// hello'], ['p', ' '], ['q', '#!/bin/x\\n// a']]) {
  const made = new vm.Script(body, { filename: file }); take(file); made.runInThisContext(); made.runInThisContext(); take(file);
}
s.disconnect();`,
};
