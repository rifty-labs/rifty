import type { ParityCase } from '../../src/types.ts';

/**
 * A recursive remove, every form that takes one (`rmSync`, `rm`, `promises.rm`, `rmdir`/`promises.rmdir`/
 * `rmdirSync` with `recursive`), with and without `force`, `maxRetries`/`retryDelay` accepted: a tree, a
 * missing name, a file, a link to a directory (the link goes), a dangling link, a path through a file, a
 * trailing slash (`d/`, `L/`: the link stays), `''`, `d/.`, `d/sub/..`, `d/..`, `sub/../d`, a parent link
 * (`L/sub`), the cwd and its ancestor, `d/sub/..` with `sub` alone in `d`. An operand ending in `..`: sync forms
 * only — Node's async `rimraf` removes the entries concurrently, through the operand, so removing the one its `..`
 * climbs out of (`d/sub/../sub`) leaves a varying sibling behind; `d/..` also rifty's own difference
 * (`backlog/runtime-js/fs-rm-async-dotdot-operand-not-node`). Each cell from inside a fresh `w/c<n>`: the result
 * (code|errno|syscall|path|message, the root redacted) and the tree after.
 */
export default {
  cwd: '/project',
  drainCapMs: 10_000,
  stdin: [],
  code: `const P=require('process');const fs=require('fs');
process.removeAllListeners('warning');process.on('warning',()=>{});
const ROOT=fs.realpathSync('.');
const red=(s)=>typeof s==='string'?s.split(ROOT).join('<R>'):s;
const cb=(f)=>new Promise((res,rej)=>f((e)=>e?rej(e):res()));
const FORMS={
 rmSync:async(p,o)=>fs.rmSync(p,o),rm:(p,o)=>cb((d)=>fs.rm(p,o,d)),promisesRm:(p,o)=>fs.promises.rm(p,o),
 rmdirSync:async(p,o)=>fs.rmdirSync(p,o),rmdir:(p,o)=>cb((d)=>fs.rmdir(p,o,d)),promisesRmdir:(p,o)=>fs.promises.rmdir(p,o),
};
const RM={recursive:{recursive:true},force:{recursive:true,force:true},retries:{recursive:true,force:true,maxRetries:2,retryDelay:1}};
const RMDIR={recursive:{recursive:true},retries:{recursive:true,maxRetries:2,retryDelay:1}};
const OPERANDS=['d','missing','f','L','X','f/x','d/','L/','','d/.','d/..','d/sub/..','sub/../d','L/sub'];
const tree=(d)=>{const out=[];const walk=(p,n)=>{const s=fs.lstatSync(p);
 if(s.isSymbolicLink())out.push(n+'@'+fs.readlinkSync(p));
 else if(s.isDirectory()){out.push(n+'/');for(const c of fs.readdirSync(p).sort())walk(p+'/'+c,n+'/'+c);}
 else out.push(n+'='+fs.readFileSync(p,'utf8'));};walk(d,'.');return out.join(' ');};
let n=0;
const cell=()=>{const c=ROOT+'/w/c'+(n++);fs.mkdirSync(c+'/d/sub',{recursive:true});fs.mkdirSync(c+'/d/e');
 fs.writeFileSync(c+'/d/sub/f1','1');fs.writeFileSync(c+'/d/g','G');fs.writeFileSync(c+'/f','F');fs.mkdirSync(c+'/sub');
 fs.symlinkSync('d',c+'/L');fs.symlinkSync('nope',c+'/X');return c;};
const show=(e)=>e.code+'|'+e.errno+'|'+e.syscall+'|'+red(e.path)+'|'+red(e.message);
const one=async(label,form,opts,dir,cwd,operand)=>{let r;
 try{P.chdir(cwd);await FORMS[form](operand,opts);r='ok';}catch(e){r=show(e);}finally{P.chdir(ROOT);}
 console.log(label,'=>',r,'::',tree(dir));};
(async()=>{
 fs.mkdirSync('w');
 for(const [form,table] of [['rmSync',RM],['rm',RM],['promisesRm',RM],['rmdirSync',RMDIR],['rmdir',RMDIR],['promisesRmdir',RMDIR]])
  for(const [name,opts] of Object.entries(table)){
   for(const operand of OPERANDS.filter((o)=>!o.endsWith('/..')||form.endsWith('Sync'))){const c=cell();await one(form+' '+name+' '+JSON.stringify(operand),form,opts,c,c,operand);}
   // The cwd itself, then an ancestor of it, by absolute path.
   let c=cell();await one(form+' '+name+' cwd',form,opts,c,c+'/d',c+'/d');
   c=cell();await one(form+' '+name+' cwd ancestor',form,opts,c,c+'/d/sub',c+'/d');
   // d/sub/.. with sub alone in d: no sibling to race, d stays.
   c=cell();fs.rmdirSync(c+'/d/e');fs.unlinkSync(c+'/d/g');await one(form+' '+name+' "d/sub/.." alone',form,opts,c,c,'d/sub/..');
  }
 fs.rmSync(ROOT+'/w',{recursive:true,force:true});
})();`,
} satisfies ParityCase;
