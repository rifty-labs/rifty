import type { ParityCase } from '../../src/types.ts';

// Node's abortChildProcess re-emits a throwing error listener's error. EventTarget
// reports the second throw after abort() returns, in the process that spawned.
export default {
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/leaf.js': 'setInterval(()=>{},1000)',
      'project/middle.js': `
      const c=new AbortController(), pre=process.argv[2]==='pre';
      const say=s=>process.stdout.write(s+':'+(Function('return process')()===process)+';');
      process.on('uncaughtException',e=>say('caught '+e.message));
      if(pre)c.abort('why');
      const child=require('child_process').spawn('node',['leaf.js'],{signal:c.signal});
      child.on('error',err=>{say(err.code+':'+err.cause);throw Error('listener')});
      child.on('spawn',()=>say('spawn'));
      child.on('exit',(code,sig)=>say('exit '+code+'/'+sig));
      child.on('close',()=>say('close'));
      if(!pre)c.abort('why');
      say('after');
    `,
    },
  },
  code: `
    const cp=require('child_process');
    (async()=>{
      for(const mode of ['pre','live']){
        const c=cp.spawn('node',['middle.js',mode]);
        let out='',err='';
        c.stdout.on('data',b=>out+=b);
        c.stderr.on('data',b=>err+=b);
        await new Promise(resolve=>c.on('close',(code,sig)=>{
          console.log(JSON.stringify([mode,out,err,code,sig]));
          resolve();
        }));
      }
    })();
  `,
} satisfies ParityCase;
