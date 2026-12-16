import type { ParityCase } from '../../src/types.ts';

export default {
  kind: 'http',
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/check.cjs': `
      const b = require('node:buffer');
      const original = b.kMaxLength;
      const load = require('module').createRequire(process.argv[1]);
      if (process.argv[2] === 'patch') b.kMaxLength = 1;
      const z = load('node:zlib');
      b.kMaxLength = original;
      console.log('same', z === require('zlib'), typeof z.gzip, z.constants.extra);
      z.constants.extra = 'child';
      try { console.log(z.gzipSync('abc').length); } catch(e) { console.log(e.code); }
    `,
      'project/plain.cjs': "console.log('plain')",
    },
  },
  code: `
    const z = require('zlib');
    z.constants.extra = 'parent';
    z.constants.gzip = 123;
    (async () => {
      for (const route of ['patch','check','plain']) {
        if (route === 'plain') Object.defineProperty(z.constants, 'unused', {
          enumerable:true, get(){ throw Error('parent getter'); }
        });
        const c = require('child_process').spawn('node',[route==='plain'?'plain.cjs':'check.cjs',route]);
        let out='', err='';
        c.stdout.on('data',b=>out+=b);
        c.stderr.on('data',b=>err+=b);
        const status=await new Promise(resolve=>c.once('close',resolve));
        console.log(route,status,out.trim(),err);
      }
      console.log(z.constants.extra, z.gzipSync('abc').length);
    })();
  `,
} satisfies ParityCase;
