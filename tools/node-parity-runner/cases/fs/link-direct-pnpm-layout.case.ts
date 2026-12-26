import type { ParityCase } from '../../src/types.ts';

/**
 * A `node_modules` laid out as pnpm lays it (a package's directory under `.pnpm/<name>@<version>/
 * node_modules`, every other name a link to one), then what an install does in it: exclusive
 * creates, renames of a fetched directory into place, a hard link tried first (refused for a
 * directory, as Linux does: `link-direct-walks.case.ts`), each directly, through a link and
 * through a link and `..`. The answers, reads through the links, and the tree after.
 */
export default {
  cwd: '/project',
  code: `const fs=require('fs');const C=fs.constants;
const V='node_modules/.pnpm';
const pkg=(name,version,deps)=>{const at=V+'/'+name+'@'+version+'/node_modules';
 fs.mkdirSync(at+'/'+name+'/lib/sub',{recursive:true});
 fs.writeFileSync(at+'/'+name+'/package.json',JSON.stringify({name,version,main:'lib/index.js'}));
 fs.writeFileSync(at+'/'+name+'/lib/index.js','module.exports='+JSON.stringify(name+'@'+version)+';');
 for(const [d,dv] of deps)fs.symlinkSync('../../'+d+'@'+dv+'/node_modules/'+d,at+'/'+d);
 return at+'/'+name;};
pkg('ms','2.1.3',[]);const debug=pkg('debug','4.4.0',[['ms','2.1.3']]);
const express=pkg('express','4.21.2',[['debug','4.4.0'],['ms','2.1.3']]);
fs.symlinkSync('.pnpm/express@4.21.2/node_modules/express','node_modules/express');
fs.mkdirSync('node_modules/.bin');fs.symlinkSync('../express/lib/index.js','node_modules/.bin/express');
const lines=[];
const run=(label,fn)=>{let r;try{const v=fn();r=v===undefined?'ok':JSON.stringify(v);}catch(e){r=e.code+'|'+e.syscall;}lines.push(label+' => '+r);};
// debug's directory: as it is, by express's link to it, by the top link to express and \`..\` from there.
for(const [k,base] of [['direct',debug],['link',V+'/express@4.21.2/node_modules/debug'],['links','node_modules/express/../debug']]){
 run(k+' wx new',()=>fs.writeFileSync(base+'/lib/sub/new.js','N',{flag:'wx'}));
 run(k+' wx again',()=>fs.writeFileSync(base+'/lib/sub/new.js','M',{flag:'wx'}));
 run(k+' wx missing dir',()=>fs.writeFileSync(base+'/lib/none/new.js','N',{flag:'wx'}));
 run(k+' wx under a file',()=>fs.writeFileSync(base+'/lib/index.js/new.js','N',{flag:'wx'}));
 run(k+' open wx',()=>fs.closeSync(fs.openSync(base+'/lib/sub/open.js','wx')));
 run(k+' copy excl',()=>fs.copyFileSync(base+'/package.json',base+'/lib/sub/package.json',C.COPYFILE_EXCL));
 run(k+' copy excl again',()=>fs.copyFileSync(base+'/package.json',base+'/lib/sub/package.json',C.COPYFILE_EXCL));
 run(k+' link dir',()=>fs.linkSync(base+'/lib/sub',base+'/lib/sub2'));
 run(k+' link onto taken',()=>fs.linkSync(base+'/lib/sub',base+'/lib/index.js'));
 run(k+' link missing dir',()=>fs.linkSync(base+'/lib/sub',base+'/none/x'));
 run(k+' rename file',()=>fs.renameSync(base+'/lib/sub/new.js',base+'/lib/moved.js'));
 run(k+' rename missing',()=>fs.renameSync(base+'/lib/ghost.js',base+'/lib/index.js/x'));
 run(k+' rename into itself',()=>fs.renameSync(base+'/lib',base+'/lib/none/x'));
 run(k+' rename back',()=>fs.renameSync(base+'/lib/moved.js',base+'/lib/sub/'+k+'.js'));
}
// A fetched package renamed into place, then again onto it (not empty), then the link to it swapped.
fs.mkdirSync(V+'/_tmp_1/node_modules/send/lib',{recursive:true});fs.writeFileSync(V+'/_tmp_1/node_modules/send/package.json','{}');
run('tmp into place',()=>fs.renameSync(V+'/_tmp_1',V+'/send@0.19.0'));
fs.mkdirSync(V+'/_tmp_2/node_modules/send',{recursive:true});
run('tmp onto placed',()=>fs.renameSync(V+'/_tmp_2',V+'/send@0.19.0'));
run('link to it',()=>fs.symlinkSync('../../send@0.19.0/node_modules/send',V+'/express@4.21.2/node_modules/send'));
run('link name taken wx',()=>fs.writeFileSync(V+'/express@4.21.2/node_modules/send','X',{flag:'wx'}));
run('swap top link',()=>{fs.symlinkSync('.pnpm/debug@4.4.0/node_modules/debug','node_modules/.tmp-link');fs.renameSync('node_modules/.tmp-link','node_modules/debug');});
run('dangling link wx',()=>{fs.symlinkSync('.pnpm/none','node_modules/none');fs.writeFileSync('node_modules/none','X',{flag:'wx'});});
run('read express',()=>fs.readFileSync('node_modules/express/lib/index.js','utf8'));
run('read ms via two links',()=>fs.readFileSync('node_modules/express/../debug/../ms/lib/index.js','utf8'));
run('realpath debug via express',()=>fs.realpathSync(express+'/../debug').slice(fs.realpathSync('.').length));
run('realpath bin',()=>fs.realpathSync('node_modules/.bin/express').slice(fs.realpathSync('.').length));
const tree=(d)=>{const out=[];const walk=(p)=>{const s=fs.lstatSync(p);
 if(s.isSymbolicLink())out.push(p+'@'+fs.readlinkSync(p));
 else if(s.isDirectory()){out.push(p+'/');for(const c of fs.readdirSync(p).sort())walk(p+'/'+c);}
 else out.push(p+'='+fs.readFileSync(p,'utf8'));};walk(d);return out;};
console.log(lines.concat(tree('node_modules')).join('\\n'));`,
} satisfies ParityCase;
