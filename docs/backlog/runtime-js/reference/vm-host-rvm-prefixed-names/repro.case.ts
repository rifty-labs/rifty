// pnpm -s test:parity repro docs/backlog/runtime-js/reference/vm-host-rvm-prefixed-names
export default {
  code: `
const vm = require('node:vm');
const run = (src) => { try { return String(vm.runInNewContext(src, {})); } catch (e) { return e.name + ': ' + e.message; } };
console.log('destructuring:', run('var $rvmA = 1; [$rvmA] = [2]; $rvmA'), '| caller global:', globalThis.$rvmA);
console.log('compound:', run('var $rvmB = 1; $rvmB += 2; $rvmB'), '| caller global:', globalThis.$rvmB);
console.log('parameter $rvm:', run('(function ($rvm) { return this === globalThis })(2)'));
console.log('toString:', run('(function () { return "$rvmg_a() and $rvm.T(this)" }).toString()'));
console.log('control:', run('var $count = 1; [$count] = [2]; $count'), '| caller global:', globalThis.$count);
`,
};
