import type { ParityCase } from '../../src/types.ts';

/**
 * `link`/`linkSync`/`promises.link`: every answer that does not depend on hard-link support — the
 * argument checks, the walks' errors and their order, `EPERM` for a directory. A file's `EPERM` on a
 * filesystem without hard links: `hard-link-unsupported.test.ts`.
 */
export default {
  cwd: '/project',
  code: `const fs=require('fs');
const show=(e)=>e?JSON.stringify([e.name,Object.entries(e),e.message]):'ok';
const sync=(...a)=>{try{fs.linkSync(...a);return 'ok'}catch(e){return show(e)}};
fs.mkdirSync('d');fs.writeFileSync('f','F');fs.writeFileSync('g','G');fs.symlinkSync('nope','dangling');fs.symlinkSync('loop','loop');
const rows=[['none','n'],['none','g'],['none','none/n'],['f/x','n'],['f/','n'],['none/','n'],['loop/x','n'],['','n'],['f',''],
 ['f','none/n'],['f','f/n'],['f','loop/n'],['f','g'],['f','g/'],['f','f'],['f','d'],['f','d/'],['f','dangling'],['f','loop'],['f','n/'],
 ['f','.'],['f','d/.'],['f','d/..'],['f','/'],['f','none/.'],
 ['d','n'],['d/','n'],['.','n'],['d','g'],['d','none/n'],['d','n/'],['dangling','g'],['loop','g'],
 [1,2],['f',2],['f\\0','n'],['f','n\\0']];
for(const r of rows)console.log('sync',JSON.stringify(r),sync(...r));
for(const a of [['f','n'],[1,'n'],[1,'n',()=>{}],['f',2,()=>{}]])try{fs.link(...a);console.log('no throw')}catch(e){console.log('call',show(e))}
console.log(fs.link.length,fs.linkSync.length,fs.promises.link.length,fs.link.name,fs.linkSync.name);
(async()=>{
 for(const r of rows)console.log('promise',await fs.promises.link(...r).then(()=>'ok',show));
 for(const r of rows.filter((r)=>typeof r[0]==='string'&&typeof r[1]==='string'&&!r.join('').includes('\\0')))
  console.log('callback',await new Promise((done)=>{fs.link(...r,(...e)=>done(e.length+show(e[0])))}));
 console.log(fs.readdirSync('.').join(),fs.readdirSync('d').join());
})();`,
} satisfies ParityCase;
