// pnpm -s test:parity matrix docs/backlog/runtime-js/reference/vm-host-rvm-prefixed-names
// Names of the rewrite's own spelling, written by a program: every way to bind, assign and read one, against Node.
export default {
  code: `
const vm = require('node:vm');
const names = ['$rvmCount', '$rvm', '$rvmo', '$rvmv', '$rvmg_x', '$rvmf_g'];
const forms = {
  'var, assign': (n) => 'var @=1; @=2; @',
  'var, compound': (n) => 'var @=1; @+=2; @',
  'var, update': (n) => 'var @=1; @++; @',
  'var, array destructuring': (n) => 'var @=1; [@]=[2]; @',
  'var, object destructuring': (n) => 'var @=1; ({a:@}={a:2}); @',
  'var, shorthand destructuring': (n) => 'var @=1; ({@}={@:2}); @',
  'var, default': (n) => 'var @=1; [@=3]=[]; @',
  'var, rest': (n) => 'var @=1; [...@]=[2,3]; @.join()',
  'var, object rest': (n) => 'var @=1; ({...@}={a:2}); JSON.stringify(@)',
  'var, for-of': (n) => 'var @=1; for (@ of [2]); @',
  'var, for-in': (n) => 'var @=1; for (@ in {k:1}); @',
  'var, for-of destructuring': (n) => 'var @=1; for ([@] of [[2]]); @',
  'var declaration destructuring': (n) => 'var [@]=[2]; @',
  'var in for-of': (n) => 'for (var @ of [2]); @',
  'no declaration, sloppy': (n) => '@=2; @',
  'no declaration, destructuring': (n) => '[@]=[2]; @',
  'let': (n) => 'let @=1; [@]=[2]; @',
  'const': (n) => 'const @=2; @',
  'let destructuring': (n) => 'let [@]=[2]; @',
  'function declaration': (n) => 'function @(){return 2} @()',
  'function name': (n) => 'function @(){} @.name',
  'class declaration': (n) => 'class @{static v=2} @.v',
  'typeof undeclared': (n) => 'typeof @',
  'typeof declared': (n) => 'var @=1; typeof @',
  'read undeclared': (n) => 'try { @ } catch (e) { e.name + ": " + e.message }',
  'delete': (n) => '@=1; [delete @, typeof @].join()',
  'in globalThis': (n) => 'var @=1; [@] = [2]; globalThis.@',
  'parameter': (n) => '(function(@){ return @ })(2)',
  'parameter destructured': (n) => '(function([@]){ return @ })([2])',
  'parameter, this of a sloppy function': (n) => '(function(@){ return this === globalThis })(2)',
  'arrow parameter': (n) => '((@) => @)(2)',
  'local var, this': (n) => '(function(){ var @ = 1; return this === globalThis })()',
  'local let, free assignment': (n) => '(function(){ let @ = 1; y = 2; return @ + y })()',
  'local var, free read': (n) => 'var q = 5; (function(){ var @ = 1; return q + @ })()',
  'local function': (n) => '(function(){ function @(){ return 2 } return @() })()',
  'local destructuring': (n) => '(function(){ let @ = 1; [@] = [2]; return @ })()',
  'catch parameter': (n) => 'try { throw 2 } catch (@) { @ }',
  'catch destructured': (n) => 'try { throw [2] } catch ([@]) { @ }',
  'catch, then a free name': (n) => 'var q = 5; try { throw 2 } catch (@) { q + @ }',
  'with': (n) => 'var o = {@: 2}; with (o) { @ }',
  'with, assign': (n) => 'var o = {@: 1}; with (o) { @ = 2 } o.@',
  'with, destructuring': (n) => 'var o = {@: 1}; with (o) { [@] = [2] } o.@',
  'eval declares': (n) => 'eval("var @ = 2"); @',
  'eval destructuring': (n) => 'var @=1; eval("[@]=[2]"); @',
  'eval reads': (n) => 'var @=2; eval("@")',
  'eval in function': (n) => '(function(){ var @ = 1; eval("[@]=[2]"); return @ })()',
  'indirect eval': (n) => '(0,eval)("var @ = 2"); @',
  'arrow in script': (n) => 'var @=1; (() => { [@] = [2] })(); @',
  'class method': (n) => 'var @=1; new (class { m() { [@] = [2] } })().m(); @',
  'class field': (n) => 'var @=1; new (class { x = ([@] = [2]) })(); @',
  'strict, assign': (n) => '"use strict"; var @=1; @=2; @',
  'strict, destructuring': (n) => '"use strict"; var @=1; [@]=[2]; @',
  'strict, undeclared': (n) => '"use strict"; try { [@]=[2]; "no throw" } catch (e) { e.name }',
  'strict, parameter, this': (n) => '"use strict"; (function(@){ return this })(2)',
  'label': (n) => '@: for (;;) break @; 2',
  'property name': (n) => 'var o = {@: 2}; o.@ + ({@(){return 1}}).@()',
  'Function constructor': (n) => 'new Function("@", "return @")(2)',
  'Function constructor body': (n) => 'var @=2; new Function("return @")()',
};
const leaked = () => Object.keys(globalThis).filter((k) => k.startsWith('$rvm'));
for (const n of names)
  for (const [form, make] of Object.entries(forms)) {
    const code = make(n).replaceAll('@', n);
    const box = {};
    let r;
    try { r = vm.runInNewContext(code, box); } catch (e) { r = 'threw ' + e.name + ': ' + e.message; }
    if (typeof r === 'function') r = 'function';
    if (r && typeof r === 'object') r = 'object';
    const own = Object.keys(box).filter((k) => k.startsWith('$rvm')).map((k) => k + '=' + (typeof box[k] === 'object' ? 'object' : typeof box[k] === 'function' ? 'function' : box[k]));
    console.log(n, '|', form, '=>', r, '| box', own.join(), '| caller', leaked().join());
    for (const k of leaked()) delete globalThis[k];
  }
`,
};
