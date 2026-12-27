import type { ParityCase } from '../../src/types.ts';

// What a script's `var`s and functions do to the global object: their order, what is there already, a refusal
// before the first statement. `plain`: `DONT_CONTEXTIFY`; `given`: a contextified object.
export default {
  code: `
    const vm = require('node:vm');
    const D = vm.constants.DONT_CONTEXTIFY;
    const t = (n, f) => { try { console.log(n, JSON.stringify(f())); } catch (e) { console.log(n, e.name, e.message); } };
    const both = (n, src, pre) => {
      for (const [k, make] of [['plain', () => vm.createContext(D)], ['given', () => vm.createContext({})]])
        t(n + ' ' + k, () => { const g = make(); pre && pre(g); return vm.runInContext(src, g); });
    };
    const d = "JSON.stringify(Object.getOwnPropertyDescriptor(this,'f'))+typeof f";
    both('order','function f(){}; var x; function g(){}; var y; Object.keys(this)');
    both('order2','var x; function f(){}; {function h(){}} var y; if(1){function k(){}} var x; Object.keys(this)');
    both('order3','var a=1; {function b(){}} function c(){}; for (var i in {}); Object.keys(this)');
    both('fn over data','function f(){}; [delete f, typeof f]',g=>{g.f=1});
    both('fn over accessor',"function f(){}; "+d,g=>Object.defineProperty(g,'f',{get(){return 1},set(){throw 1},configurable:true}));
    both('fn over fixed accessor',"globalThis.ran=1;function f(){}; "+d,g=>Object.defineProperty(g,'f',{get(){return 1},set(v){this.setTo=typeof v},configurable:false}));
    both('fn over fixed writable enumerable',"function f(){}; "+d,g=>Object.defineProperty(g,'f',{value:1,writable:true,enumerable:true,configurable:false}));
    both('fn over fixed writable hidden',"function f(){}; "+d,g=>Object.defineProperty(g,'f',{value:1,writable:true,enumerable:false,configurable:false}));
    both('fn over readonly',"function f(){}; "+d,g=>Object.defineProperty(g,'f',{value:1,writable:false,enumerable:true,configurable:false}));
    both('fn over readonly configurable',"function f(){}; "+d,g=>Object.defineProperty(g,'f',{value:1,writable:false,enumerable:false,configurable:true}));
    both('fn twice',"function f(){return 1}; function f(){return 2}; f()");
    both('fn again in another script',"function f(){}; "+d,g=>vm.runInContext('function f(){}',g));
    both('fn over var',"function f(){}; "+d,g=>vm.runInContext('var f=1',g));
    both('fn over inherited',"function f(){}; "+d,g=>vm.runInContext("Object.setPrototypeOf(this,{f:1})",g));
    both('fn over let',"function f(){}",g=>vm.runInContext('let f=1',g));
    both('var over accessor',"var f; f",g=>Object.defineProperty(g,'f',{get(){return 1},configurable:false}));
    both('var not extensible',"var x",g=>Object.preventExtensions(g));
    both('fn not extensible',"function x(){}",g=>Object.preventExtensions(g));
    both('fn not extensible, there',"function f(){}; "+d,g=>{g.f=1;Object.preventExtensions(g)});
    both('var not extensible, there',"var f; f",g=>{g.f=1;Object.preventExtensions(g)});
    both('eval fn over fixed accessor',"eval('function f(){}');"+d,g=>Object.defineProperty(g,'f',{get(){return 1},configurable:false}));
    both('eval fn over data',"eval('function f(){}');"+d,g=>{g.f=1});
    both('eval order',"eval('function f(){}; var x; function g(){}');Object.keys(this)");
    both('block fn over fixed accessor',"{function f(){}} "+d,g=>Object.defineProperty(g,'f',{get(){return 1},set(v){this.setTo=typeof v},configurable:false}));
    both('two, second refused',"function a(){}; var b; function f(){}",g=>Object.defineProperty(g,'f',{get(){return 1},configurable:false}));
    both('let over fixed',"let f=2; f",g=>Object.defineProperty(g,'f',{value:1,configurable:false}));
    both('let over data',"let f=2; f",g=>{g.f=1});
    both('let over fn',"let f=2; f",g=>vm.runInContext('function f(){}',g));
    t('symbols',()=>[Object.getOwnPropertySymbols(vm.createContext(D)).length,Object.getOwnPropertySymbols(vm.createContext({})).length,Reflect.ownKeys(vm.createContext({})).length]);
    t('frozen sandbox',()=>vm.runInContext('1+a',vm.createContext(Object.freeze({a:1}))));
    t('setter in proto',()=>{const g=vm.createContext(D);let c=0;Object.setPrototypeOf(g,{set x(v){c++}});Object.preventExtensions(g);try{vm.runInContext('var x',g)}catch(e){return [e.name,e.message,c]}});
    both('eval block fn',"eval('{function f(){}}');"+d);
    both('hidden configurable',"function f(){}; "+d,g=>Object.defineProperty(g,'f',{value:1,writable:true,enumerable:false,configurable:true}));
    both('getter only',"function f(){}; "+d,g=>Object.defineProperty(g,'f',{get(){return 1},enumerable:true,configurable:true}));
    both('setter kept',"function f(){}; [typeof this.setTo,"+d+"]",g=>Object.defineProperty(g,'f',{get(){return 1},set(v){this.setTo=typeof v},enumerable:true,configurable:true}));
    both('eval hidden configurable',"eval('function f(){}'); "+d,g=>Object.defineProperty(g,'f',{value:1,writable:true,enumerable:false,configurable:true}));
    both('eval readonly configurable',"eval('function f(){}'); "+d,g=>Object.defineProperty(g,'f',{value:1,writable:false,enumerable:false,configurable:true}));
    both('eval over script fn',"function f(){}; eval('function f(){}'); "+d);
    both('eval fn not extensible',"eval('function x(){}')",g=>Object.preventExtensions(g));
    both('eval var not extensible',"eval('var x')",g=>Object.preventExtensions(g));
    for(const k of ['plain','given'])t('let after refused '+k,()=>{const g=vm.createContext(k==='plain'?D:{});Object.defineProperty(g,'f',{get(){return 1},configurable:false});try{vm.runInContext('let l; function f(){}',g)}catch{} return vm.runInContext('let l=5; l',g)});
    for(const o of [Object.freeze({a:1}),Object.seal({a:1}),Object.preventExtensions({a:1})])t('fixed object',()=>{const c=vm.createContext(o);return [vm.isContext(o),vm.runInContext('var v=1; a=2; b=3; function f(){}; [a, typeof b, typeof v, typeof f]',c),Object.keys(o)]});
  `,
} satisfies ParityCase;
