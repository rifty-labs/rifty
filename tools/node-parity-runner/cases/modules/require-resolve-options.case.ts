import type { ParityCase } from '../../src/types.ts';

/**
 * `require.resolve(request, options)`, `require.resolve.paths(request)` and `options.paths` of
 * `Module._resolveFilename`: ts-node, resolve-from, Nest CLI and pino look packages up from another
 * directory through them.
 */
export default {
  code: String.raw`
const R=__dirname; const show=(n,f)=>{let r;try{r=f()}catch(e){r={err:e.name,code:e.code,msg:e.message,stack:e.requireStack}} console.log(n, String(JSON.stringify(r)).replaceAll(R,'<R>'))};
const q=require.resolve;
show('len',()=>[q.name,q.length,q.paths.name,q.paths.length,Object.keys(q),Object.keys(require)]);
show('foo dep',()=>q('foo',{paths:[R+'/dep']}));
show('foo two',()=>q('foo',{paths:[R+'/other',R+'/dep']}));
show('foo empty',()=>q('foo',{paths:[]}));
show('foo undefined',()=>q('foo',{paths:undefined}));
show('foo {}',()=>q('foo',{}));
show('foo null',()=>q('foo',null));
show('foo string opt',()=>q('foo','x'));
show('paths string',()=>q('foo',{paths:R+'/dep'}));
show('paths null',()=>q('foo',{paths:null}));
show('paths [1]',()=>q('foo',{paths:[1]}));
show('./x dep',()=>q('./x',{paths:[R+'/dep']}));
show('./x [1]',()=>q('./x',{paths:[1]}));
show('./x empty',()=>q('./x',{paths:[]}));
show('./x two',()=>q('./x',{paths:[R+'/other',R+'/dep']}));
show('./x file as path',()=>q('./x',{paths:[R+'/dep/x.js']}));
show('../dep/x',()=>q('../dep/x',{paths:[R+'/other']}));
show('. ',()=>q('.',{paths:[R+'/dep/node_modules/foo']}));
show('abs',()=>q(R+'/dep/x',{paths:[R+'/other']}));
show('../x missing dir',()=>q('../x',{paths:[R+'/missing']}));
show('../x file as path',()=>q('../x',{paths:[R+'/dep/x.js']}));
show('. file as path',()=>q('.',{paths:[R+'/dep/x.js']}));
show('../x beside itself',()=>q('../x',{paths:[R+'/x']}));
for (const [r,d] of [['.','/twin'],['./','/twin'],['..','/twin/sub'],['./sub/..','/twin'],['./x.js/','/dep']]) show(r+' '+d,()=>q(r,{paths:[R+d]}));
show('directory only',()=>['./twin','./twin/','./twin/.','./twin/sub/..',R+'/twin/'].map((r)=>q(r)));
show('exp sub',()=>q('exp/sub',{paths:[R+'/dep']}));
show('#y with paths',()=>q('#y',{paths:[R+'/dep']}));
show('missing',()=>q('nope',{paths:[R+'/dep']}));
show('missing rel',()=>q('./nope',{paths:[R+'/dep']}));
show('fs',()=>[q('fs'),q('node:fs'),q('fs',{paths:[R]}),q('fs/promises')]);
show('num',()=>q(1)); show('empty',()=>q('')); show('none',()=>q());
// Above the project the chains differ by host; Node adds its global directories.
const tail=(a)=>a&&a.filter(p=>p.startsWith(R+'/'));
show('paths foo',()=>tail(q.paths('foo'))); show('paths is module.paths',()=>q.paths('foo')===module.paths);
show('paths rel',()=>[q.paths('./a'),q.paths('..'),q.paths('.'),tail(q.paths('.x')),tail(q.paths('/a')),tail(q.paths('#y'))]);
show('paths builtin',()=>[q.paths('fs'),q.paths('node:fs')]);
show('paths num',()=>q.paths(1));
show('live',()=>{module.paths.unshift(R+'/dep/node_modules');return tail(q.paths('foo'))});
const c=require('module').createRequire(R+'/other/imaginary');
show('cr',()=>[tail(c.resolve.paths('foo')),c.resolve.paths('./foo'),c.resolve('./x',{paths:[R+'/nope',...c.resolve.paths('./x'),R+'/dep']})]);
// A directory, with its slash: the base of the project's own packages.
const d=require('module').createRequire(R+'/dep/');
show('cr dir',()=>[tail(d.resolve.paths('foo')),d.resolve.paths('./x'),d.resolve('foo',{paths:d.resolve.paths('foo')}),d.resolve('./x')]);
show('cr dir missing',()=>d('./nope'));
show('no parent',()=>require('module')._resolveFilename('nope',null,false,{paths:[R]}));
show('parent id',()=>require('module')._resolveFilename('nope',{id:'virtual'},false,{paths:[R]}));
for (const p of [{},{id:'v',filename:'relative.js'},{id:'v',filename:R+'/dep/x.js'}]) show('parent '+Object.keys(p),()=>require('module')._resolveFilename('nope',p,false,{paths:[]}));
show('M._resolveFilename',()=>require('module')._resolveFilename('foo',module,false,{paths:[R+'/dep']}));
show('proto paths',()=>q('foo',Object.create({paths:[R+'/dep']})));
show('order getter',()=>{let n=0;q('foo',{get paths(){n++;return [R+'/dep']}});return n});
`,
  setup: {
    files: {
      'dep/x.js': '1',
      'dep/node_modules/foo/index.js': '1',
      'dep/node_modules/exp/package.json':
        '{"name":"exp","exports":{".":"./i.js","./sub":"./s.js"}}',
      'dep/node_modules/exp/i.js': '1',
      'dep/node_modules/exp/s.js': '1',
      'other/keep.txt': '',
      'twin.js': '1',
      'twin/index.js': '1',
      'twin/sub/keep.txt': '',
      'node_modules/foo/index.js': '1',
      'package.json': '{"name":"self","imports":{"#y":"./y.js"}}',
      'y.js': '1',
      'x.js': '1',
    },
  },
} satisfies ParityCase;
