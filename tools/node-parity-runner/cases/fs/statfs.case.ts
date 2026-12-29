import type { ParityCase } from '../../src/types.ts';

/**
 * `fs.statfs` and `fs.promises.statfs`: the `StatFs` object, `bigint`, arguments, errors. The harness host
 * reads its real disk for both sides; the numbers move between two calls, so only what holds of them is compared.
 */
export default {
  cwd: '/project',
  code: `const fs=require('fs');const {promisify,inspect}=require('util');
const said=(e)=>[e.name,e.code,e.errno,e.syscall,e.path,e.message].join('|');
const now=(f)=>{try{return typeof f()}catch(e){return [e.name,e.code,e.message].join('|')}};
const shape=(s)=>[s.constructor.name,inspect(s).split(' ')[0],Object.keys(s).join(),[...new Set(Object.values(s).map((v)=>typeof v))].join()];
const p=fs.promises.statfs;const none=()=>{};
(async()=>{
fs.writeFileSync('f','x');fs.mkdirSync('d');fs.symlinkSync('d','l');fs.symlinkSync('gone','dangling');
const s=await p('d');const b=await p('d',{bigint:true});
console.log(shape(s),shape(b));
console.log(s.bsize,s.frsize,s.blocks>0,s.bfree<=s.blocks,s.bavail<=s.bfree,s.bavail<s.blocks,s.bavail>0,Number.isSafeInteger(s.bavail),b.bsize);
for(const [n,...a] of [['file','f'],['link','l'],['root','/'],['url',new URL('file:///')],['buffer',Buffer.from('d')],['bigint 1','d',{bigint:1}],['string option','d','x'],
 ['missing','nope/x'],['dangling','dangling'],['under a file','f/x'],['file with a slash','f/'],['empty',''],['number',1],['object',{}],['nul','a\\0'],['null option','d',null]])
 console.log(n,await p(...a).then(shape,said));
console.log([p.name,p.length,fs.statfs.name,fs.statfs.length,s.constructor.length],new s.constructor(1,2,3,4,5,6,7,8));
let reads=0;const counted={get bigint(){reads++;return false}};await p('d',counted);console.log(reads);await new Promise((done)=>fs.statfs('d',counted,done));console.log(reads);
const {Promise:P,BigInt:B}=globalThis;globalThis.Promise=class extends P{};globalThis.BigInt=Number;console.log(shape(await p('d',{bigint:true})),(await p('d')).blocks>0);globalThis.Promise=P;globalThis.BigInt=B;
console.log(now(()=>fs.statfs('d')),now(()=>fs.statfs('d',{})),now(()=>fs.statfs(1)),now(()=>fs.statfs(1,none)),now(()=>fs.statfs('a\\0',none)),now(()=>fs.statfs('d',null,none)));
await new Promise((done)=>fs.statfs('d',(...a)=>{console.log(a.length,a[0],shape(a[1]));done()}));
await new Promise((done)=>fs.statfs('d',{bigint:true},(...a)=>{console.log(a.length,a[0],shape(a[1]));done()}));
await new Promise((done)=>fs.statfs('nope',(...a)=>{console.log(a.length,said(a[0]));done()}));
console.log(shape(await promisify(fs.statfs)('d')));
})();`,
} satisfies ParityCase;
