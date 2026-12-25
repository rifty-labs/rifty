import type { ParityCase } from '../../src/types.ts';

/** `Module._preloadModules`, and `_resolveFilename` for a parent without a file or with its own `paths`. */
export default {
  code: String.raw`
const M=require('module'); const R=__dirname;
const show=(n,f)=>{let r;try{r=f()}catch(e){r=[e.name,e.code,e.message,e.requireStack]} console.log(n, String(JSON.stringify(r)).replaceAll(R,'<R>'))};
show('names',()=>[M._preloadModules.name,M._preloadModules.length,M.runMain.name,M.runMain.length,typeof M._preloadModules.prototype,typeof M.runMain.prototype]);
show('nonarray',()=>M._preloadModules('x'));
show('pre',()=>M._preloadModules([R+'/pre.js']));
show('pre missing',()=>M._preloadModules(['nope']));
show('pre num',()=>M._preloadModules([1]));
show('no parent',()=>M._resolveFilename('nope'));
show('id only',()=>M._resolveFilename('nope',{id:'x',paths:[]}));
show('dead paths',()=>M._resolveFilename('foo',{id:'x',paths:[R+'/none',1]}));
show('id with paths',()=>M._resolveFilename('foo',{id:'x',paths:[R+'/none',R+'/node_modules']}));
`,
  setup: {
    files: {
      'pre.js':
        "console.log('pre', module.parent.id, module.parent.filename, require.main === module);",
      'node_modules/foo/index.js': '',
    },
  },
} satisfies ParityCase;
