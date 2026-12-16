import type { ParityCase } from '../../src/types.ts';

// The pipe closes after Node's stream callbacks. Register finished before
// 'end' on a live pipe and after resume on a failed launch (8b g-child-stdio).
export default {
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/write.cjs': 'process.stdout.write("payload"); process.stderr.write("diagnostic");',
    },
  },
  code: `
    const { spawn } = require('child_process');
    const { Writable, finished, pipeline } = require('stream');
    const child = spawn('node', ['write.cjs']);
    child.stdin.end();
    const stdout = [], stderr = [];
    pipeline(child.stdout, new Writable({write(b,e,cb){stdout.push(String(b)); cb()}}), e=>stdout.push('pipeline '+e));
    child.stdout.on('end',()=>stdout.push('end')).on('close',()=>stdout.push('close'));
    finished(child.stderr, (...args)=>stderr.push('finished '+args.length));
    child.stderr.on('data', b=>stderr.push(String(b))).on('end',()=>stderr.push('end')).on('close',()=>stderr.push('close'));
    child.on('close', code=>setImmediate(()=>{
      console.log(code,stdout.join(','),stderr.join(','));
      const failed=spawn('node',['write.cjs'],{cwd:'/missing'});
      failed.on('error',e=>console.log(e.code));
      failed.stdout.on('end',()=>console.log('end')).on('close',()=>console.log('close'));
      failed.stdout.resume();
      finished(failed.stdout,(...args)=>console.log('finished',args.length));
    }));
  `,
} satisfies ParityCase;
