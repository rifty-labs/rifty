import type { ParityCase } from '../../src/types.ts';

/** A Linux owner can retain uid/gid. The syscall still changes metadata. */
const checks = `const fs=require('node:fs'), uid=process.getuid(), gid=process.getgid();
const out={};
const error=f=>{try{f();return 'ok'}catch(e){return [e.code,e.syscall,e.message]}};
fs.writeFileSync('f','data');fs.mkdirSync('d');fs.symlinkSync('f','link');
const owner=s=>[s.uid===uid,s.gid===gid,s.mode&0o7777];
fs.chmodSync('f',0o7777);
out.file=owner(fs.statSync('f'));
out.symlink=owner(fs.lstatSync('link'));
out.ret=fs.chownSync('link',uid,gid)===undefined;
out.target=owner(fs.statSync('f'));
fs.chmodSync('d',0o7777);fs.chownSync('d',uid,-1);
out.directory=owner(fs.statSync('d'));
out.errors=[error(()=>fs.chownSync('absent',uid,gid)),error(()=>fs.chownSync('f/missing',-1,gid)),
 error(()=>fs.chownSync('f',-2,gid)),error(()=>fs.chownSync('f',uid,4294967296)),
 error(()=>fs.chownSync('f',uid,1.5)),error(()=>fs.chownSync('f',null,gid)),
 error(()=>fs.chown('f',uid,gid,0))];
fs.chmodSync('f',0o7600);
let sync=true;
fs.chown('f',-1,0xffffffff,async function(err){
 out.callback=[sync,arguments.length,err,owner(fs.statSync('f'))];
 fs.chmodSync('f',0o6755);
 out.promise=(await fs.promises.chown('f',uid,gid))===undefined;
 out.after=owner(fs.statSync('f'));
 try{await fs.promises.chown('absent',uid,gid)}catch(e){out.missing=[e.code,e.syscall,e.path]}
 fs.chown('gone',uid,gid,e=>{out.error=[e.code,e.syscall,e.path];console.log(JSON.stringify(out))});
});
sync=false;`;

// The default harness exposes the host process. Use the guest login and its FS relay.
export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  code: `require('node:child_process').spawn('node', ['-e', ${JSON.stringify(checks)}],
  {stdio:'inherit'}).on('close', code=>console.log('exit',code));`,
  expected: /"target":\[true,true,1023\].*\nexit 0$/,
} satisfies ParityCase;
