export default {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/project',
  setup: {
    files: {
      'project/micro.js': 'queueMicrotask(()=>{throw new Error("boom")})',
      'project/sync.js': 'throw new Error("boom")',
      'project/timer.js': 'setTimeout(()=>{throw new Error("boom")},1)',
      'project/listener.js':
        'process.on("uncaughtException",e=>console.log("child heard",e.message));queueMicrotask(()=>{throw new Error("boom")})',
    },
  },
  expectedPhysicalWorkers: 4,
  nodeCliEval: {
    sequential: [
      {
        label: 'micro.js',
        nodeArgv: [
          '-e',
          'const c=require("node:child_process").spawn("node",["micro.js"],{stdio:["ignore","pipe","pipe"]});let o="",e="";c.stdout.on("data",d=>o+=d);c.stderr.on("data",d=>e+=d);c.on("close",(code)=>console.log(JSON.stringify({code,o,report:/Error: boom/.test(e)})))',
        ],
      },
      {
        label: 'sync.js',
        nodeArgv: [
          '-e',
          'const c=require("node:child_process").spawn("node",["sync.js"],{stdio:["ignore","pipe","pipe"]});let o="",e="";c.stdout.on("data",d=>o+=d);c.stderr.on("data",d=>e+=d);c.on("close",(code)=>console.log(JSON.stringify({code,o,report:/Error: boom/.test(e)})))',
        ],
      },
      {
        label: 'timer.js',
        nodeArgv: [
          '-e',
          'const c=require("node:child_process").spawn("node",["timer.js"],{stdio:["ignore","pipe","pipe"]});let o="",e="";c.stdout.on("data",d=>o+=d);c.stderr.on("data",d=>e+=d);c.on("close",(code)=>console.log(JSON.stringify({code,o,report:/Error: boom/.test(e)})))',
        ],
      },
      {
        label: 'listener.js',
        nodeArgv: [
          '-e',
          'const c=require("node:child_process").spawn("node",["listener.js"],{stdio:["ignore","pipe","pipe"]});let o="",e="";c.stdout.on("data",d=>o+=d);c.stderr.on("data",d=>e+=d);c.on("close",(code)=>console.log(JSON.stringify({code,o,report:/Error: boom/.test(e)})))',
        ],
      },
    ],
  },
};
