import type { ParityCase } from '../../src/types.ts';

export default {
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/send.js': `
        setImmediate(() => {
          process.send('one');
          process.send('two');
          switch (process.argv[2]) {
            case 'fatal': throw Error('after-send');
            case 'exit': process.exit(5);
            case 'kill': setInterval(()=>{},1000);
          }
        });
      `,
      'project/leaf.js': `
        process.stdin.on('data', () => {});
        process.stdin.on('end', () => process.exit(0));
        setTimeout(() => process.exit(44), 10000);
      `,
      'project/middle.js': `
        const [method,mode]=process.argv.slice(2);
        const child=require('child_process')[method]('node',['leaf.js'],{timeout:mode==='live'?100:2**31-1});
        if(mode==='exit') process.exit(3);
        if(mode==='kill') process.send('ready');
        // Keep the receiver live independently of execFile's tracking.
        const hold=setInterval(()=>{},1000);
        child.once('close',(code,signal)=>{
          clearInterval(hold);
          process.stdout.write(JSON.stringify([code,signal,child.killed]));
        });
      `,
    },
  },
  code: `
    const {fork}=require('child_process');
    const run=(file,...args)=>new Promise(resolve=>{
      const child=fork(file,args,{silent:true,execArgv:[]});
      const events=[];
      let out='',err='';
      child.stdout.on('data',b=>out+=b);
      child.stderr.on('data',b=>err+=b);
      child.on('message',message=>{
        events.push([message,child.connected,child.exitCode,child.signalCode]);
        if(message==='ready'||(message==='two'&&args[0]==='kill')) child.kill('SIGKILL');
      });
      child.on('disconnect',()=>{
        events.push('disconnect');
        child.removeAllListeners('message');
      });
      child.on('exit',(...status)=>events.push(['exit',...status]));
      child.on('close',(...status)=>{
        events.push(['close',...status]);
        console.log(JSON.stringify([args,events,out,err.includes('Error: after-send'),err==='']));
        resolve();
      });
    });
    (async()=>{
      for(const mode of ['natural','exit','fatal','kill']) await run('send.js',mode);
      for(const method of ['spawn','execFile'])
        for(const mode of ['exit','kill','live']) await run('middle.js',method,mode);
    })();
  `,
} satisfies ParityCase;
