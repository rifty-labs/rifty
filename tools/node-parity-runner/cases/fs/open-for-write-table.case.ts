import type { ParityCase } from '../../src/types.ts';

/**
 * Every open(2) for writing against every kind of name: which error wins, what is made, its mode under
 * the umask, what is emptied, where a write goes. Rows are the product of the lists, none by hand:
 * access × the 64 sets of `O_CREAT|O_EXCL|O_TRUNC|O_APPEND|O_DIRECTORY|O_NOFOLLOW` by `openSync`; the
 * string flags by `openSync`, `open`, `promises.open`, `createWriteStream`. Each row has a tree of its own
 * and prints the answer, then what one byte written changed in that tree.
 * On a guest's remote store: `open-for-write-stores.test.ts`.
 */
export const openForWriteTable = (cwd: string): ParityCase => ({
  cwd,
  drainCapMs: 20_000,
  code: `const fs=require('fs');const C=fs.constants;
// It makes files by relative names: only in the empty directory a case runs in.
if(fs.readdirSync('.').length!==0)throw new Error('not a scratch directory');
// The realm runs other cases after this one: its mask is given back.
const proc=require('node:process');const mask=proc.umask(0o027);
const NAMES=['new','f','d','lf','llf','ld','dangling','deep','loop','lslash','fslash','f/x','none/x','d/new','d/e','ld/new','ld/e',
 'lf/x','loop/x','dangling/x','f/','d/','new/','ld/','f/.','d/.','d/..','none/..','./new','d/../f','d/../new','ld/../f','none/../f','f/../new','..x','d//e'];
const make=(t)=>{fs.mkdirSync(t+'/d',{recursive:true});fs.writeFileSync(t+'/f','OLD',{mode:0o600});fs.writeFileSync(t+'/d/e','IN',{mode:0o644});
 for(const [to,at] of [['f','lf'],['lf','llf'],['d','ld'],['gone','dangling'],['none/gone','deep'],['loop','loop'],['d/','lslash'],['f/','fslash']])fs.symlinkSync(to,t+'/'+at);};
const list=(t,at='')=>fs.readdirSync(t+at).sort().flatMap((n)=>{const p=at+'/'+n,s=fs.lstatSync(t+p);
 if(s.isDirectory())return [p.slice(1)+'/',...list(t,p)];
 return [p.slice(1)+(s.isSymbolicLink()?'->'+fs.readlinkSync(t+p):' '+(s.mode&0o7777).toString(8)+' '+JSON.stringify(fs.readFileSync(t+p,'utf8')))];});
const err=(e)=>[e.code,e.errno,e.syscall,e.path,e.message].join('|');
const attempt=(run)=>{try{return run()}catch(e){return err(e)}};
let trees=0;make('t');const whole=list('t');
const changed=(t)=>{const now=list(t);
 return [...whole.filter((x)=>!now.includes(x)).map((x)=>'-'+x),...now.filter((x)=>!whole.includes(x)).map((x)=>'+'+x)].join(' ; ')||'as it was';};
const byFd=(fd)=>{const s=fs.fstatSync(fd);const r='fd '+(s.isFile()?'file':'other')+' size '+s.size+' wrote '+attempt(()=>fs.writeSync(fd,'Z'));fs.closeSync(fd);return r;};
const row=(op,flag,name,run)=>{const t='t'+trees++;make(t);
 // Every tree has a name of its own; the rows do not show it.
 const say=(answer)=>console.log([op,flag,name,answer.split(t+'/').join(''),changed(t)].join(' | '));
 const answer=run(t+'/'+name);
 return answer instanceof Promise?answer.then(say):say(answer);};
(async()=>{try{
const BITS=['CREAT','EXCL','TRUNC','APPEND','DIRECTORY','NOFOLLOW'];
for(const access of ['WRONLY','RDWR'])for(let set=0;set<64;set++){
 const bits=BITS.filter((_,i)=>set&(1<<i));
 const flags=bits.reduce((all,b)=>all|C['O_'+b],C['O_'+access]);
 for(const name of NAMES)row('openSync',[access,...bits].join('+'),name,(p)=>attempt(()=>byFd(fs.openSync(p,flags))));
}
 for(const flag of ['r+','w','wx','w+','wx+','a','ax','a+','ax+'])for(const name of NAMES){
  row('openSync',flag,name,(p)=>attempt(()=>byFd(fs.openSync(p,flag,0o777))));
  await row('open',flag,name,(p)=>new Promise((done)=>fs.open(p,flag,0o777,(e,fd)=>done(e?err(e):byFd(fd)))));
  await row('promises.open',flag,name,async(p)=>{let h;try{h=await fs.promises.open(p,flag,0o777)}catch(e){return err(e)}
   const n=await h.write('Z').then((r)=>r.bytesWritten,err);await h.close();return 'wrote '+n;});
  await row('createWriteStream',flag,name,(p)=>new Promise((done)=>{const said=[];
   const s=fs.createWriteStream(p,{flags:flag,mode:0o777});s.on('open',()=>said.push('open'));s.on('error',(e)=>said.push(err(e)));
   s.on('close',()=>done(said.join(' ')));s.end('Z');}));
 }
}finally{proc.umask(mask)}})();`,
});

export default openForWriteTable('/app');
