export default {
  kind: 'http',
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/child.cjs': `
    require('zlib').deflate('hello', () => {
      const log = [];
      function mark(x){log.push(x);if(log.length===2)console.log(log.join(','))}
      setTimeout(()=>mark('timeout'),0);
      setImmediate(()=>mark('immediate'));
      const end=Date.now()+5;
      while(Date.now()<end){}
    });
  `,
    },
  },
  code: "require('child_process').spawn('node',['child.cjs']).stdout.pipe(process.stdout)",
};
