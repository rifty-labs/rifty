import type { ParityCase } from '../../src/types.ts';

/**
 * Generated: the walks of an exclusive create, a rename and a hard link, deep in the tree (a store
 * proves a directory there in one call when no link is on the way). Final name {absent, file, dir,
 * link to a file, dangling link, link to a dir} × the way to it {plain, a link in the middle, a
 * dangling link, a loop, a file, a missing directory, `..` after a name, `.`, `//`, the cell
 * itself} × {nothing, `/`, `/.`} after it × each operation, on a fresh fixture: the answer
 * (code|syscall) and the tree after it.
 *
 * `link` from a directory: Linux refuses it (`EPERM`) once both walks hold, as rifty refuses every
 * hard link (`hard-link-unsupported.test.ts`), so each cell is Node's answer.
 */
export default {
  cwd: '/project',
  code: `const fs=require('fs');const C=fs.constants;
const FINAL={absent:'new',file:'file',dir:'dir',linkFile:'ln',dangling:'dl',linkDir:'dd'};
const WAY={plain:'r/s/',middleLink:'m/s/',middleDangling:'dg/s/',middleLoop:'lp/s/',file:'f/',missing:'r/ghost/',dotdot:'r/s/dir/../',dot:'r/./s/',slashes:'r//s/',cell:''};
const AFTER=['','/','/.'];
const OPS={
 wx:(p)=>fs.writeFileSync(p,'W',{flag:'wx'}),
 openWx:(p)=>fs.closeSync(fs.openSync(p,'wx')),
 copyExcl:(p,d)=>fs.copyFileSync(d+'/src',p,C.COPYFILE_EXCL),
 renameTo:(p,d)=>fs.renameSync(d+'/src',p),
 renameDirTo:(p,d)=>fs.renameSync(d+'/sd',p),
 renameFrom:(p,d)=>fs.renameSync(p,d+'/out'),
 renameGhostTo:(p,d)=>fs.renameSync(d+'/ghost',p),
 linkDirTo:(p,d)=>fs.linkSync(d+'/sd',p),
};
const fixture=(d)=>{
 fs.mkdirSync(d+'/r/s/dir',{recursive:true});fs.writeFileSync(d+'/r/s/dir/k','K');fs.writeFileSync(d+'/r/s/file','F');
 fs.symlinkSync('file',d+'/r/s/ln');fs.symlinkSync('ghost',d+'/r/s/dl');fs.symlinkSync('dir',d+'/r/s/dd');
 fs.symlinkSync('r',d+'/m');fs.symlinkSync('nowhere',d+'/dg');fs.symlinkSync('lp',d+'/lp');
 fs.writeFileSync(d+'/f','T');fs.writeFileSync(d+'/src','S');fs.mkdirSync(d+'/sd');fs.writeFileSync(d+'/sd/q','Q');
};
const tree=(d)=>{const out=[];const walk=(p,n)=>{const s=fs.lstatSync(p);
 if(s.isSymbolicLink())out.push(n+'@'+fs.readlinkSync(p));
 else if(s.isDirectory()){out.push(n+'/');for(const c of fs.readdirSync(p).sort())walk(p+'/'+c,n+'/'+c);}
 else out.push(n+'='+fs.readFileSync(p,'utf8'));};
 for(const c of fs.readdirSync(d).sort())walk(d+'/'+c,c);return out.join(' ');};
const lines=[];let n=0;fs.mkdirSync('x/y',{recursive:true});
for(const [fk,fin] of Object.entries(FINAL))for(const [wk,way] of Object.entries(WAY))for(const after of AFTER)for(const op of Object.keys(OPS)){
 const d='x/y/c'+(n++);fs.mkdirSync(d);fixture(d);
 const p=d+'/'+way+fin+after;let r;
 try{OPS[op](p,d);r='ok';}catch(e){r=e.code+'|'+e.syscall;}
 lines.push(fk+' '+wk+' "'+after+'" '+op+' => '+r+' :: '+tree(d));
 fs.rmSync(d,{recursive:true,force:true});
}
console.log(lines.join('\\n'));`,
} satisfies ParityCase;
