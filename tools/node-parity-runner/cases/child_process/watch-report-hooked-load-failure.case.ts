import type { ParityCase } from '../../src/types.ts';

// `node --watch` under `module.registerHooks`: a file whose load fails (types not strippable, a
// hook that throws or exits on it) is named to the watcher before its load, so saving its fix
// restarts the program. Only messages are printed: stdout is another pipe, in no order with them.
const FILES = {
  '/project/pass.mjs':
    "import {registerHooks} from 'node:module';registerHooks({load(u,c,n){return n(u,c)}})",
  '/project/strict.mjs':
    "import {registerHooks} from 'node:module';registerHooks({load(u,c,n){const r=n(u,c);if(String(r.source??'').includes('@@'))throw new SyntaxError('refused');return r}})",
  '/project/bad.ts': 'const x: = 1',
  '/project/routes.ts': 'export const r: = 2',
  '/project/viaroute.mjs': "import './routes.ts'",
  '/project/dynroute.mjs': "for(let i=0;i<2;i++)await import('./routes.ts').catch(()=>{})",
  '/project/at.mjs': 'export const a = 1; // @@',
  '/project/viaat.mjs': "import './at.mjs'",
  '/project/exits.mjs':
    "import {registerHooks} from 'node:module';registerHooks({load(u,c,n){try{return n(u,c)}catch{process.exit(3)}}})",
  '/project/inner.mjs':
    "import {registerHooks} from 'node:module';registerHooks({load(u,c,n){if(u.endsWith('/inner.cjs'))throw new Error('refused');return n(u,c)}})",
  '/project/inner.cjs': 'exports.a = 1',
  '/project/outer.cjs': "module.exports = require('./inner.cjs')",
  '/project/viaouter.mjs': "import './outer.cjs'",
  '/project/within.mjs':
    "import {registerHooks,createRequire} from 'node:module';const r=createRequire(import.meta.url);registerHooks({resolve(s,c,n){if(s==='./gone.mjs')try{r('./viaroute.mjs')}catch{}return n(s,c)}})",
  '/project/viagone.mjs': "await import('./gone.mjs').catch(()=>{})",
};
const RUNS = [
  [['--import', './pass.mjs'], 'bad.ts'],
  [['--import', './pass.mjs'], 'viaroute.mjs'],
  [['--import', './pass.mjs'], 'dynroute.mjs'],
  [['--import', './strict.mjs'], 'at.mjs'],
  [['--import', './strict.mjs'], 'viaat.mjs'],
  [['--import', './exits.mjs'], 'bad.ts'],
  [['--import', './exits.mjs'], 'viaroute.mjs'],
  [['--import', './inner.mjs'], 'viaouter.mjs'],
  [['--import', './within.mjs'], 'viagone.mjs'],
];

export default {
  setup: { files: FILES },
  cwd: '/project',
  code: `
const { fork } = require('node:child_process');
const root = process.cwd();
module.exports = (async () => {
  for (const [execArgv, entry] of ${JSON.stringify(RUNS)}) {
    console.log('--', execArgv.join(' '), entry);
    await new Promise((done) => {
      const child = fork('./' + entry, {
        execArgv,
        env: { ...process.env, NODE_PATH: '', WATCH_REPORT_DEPENDENCIES: '1' },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      child.on('message', (message) => console.log(JSON.stringify(message).replaceAll(root, '')));
      child.on('close', (code) => done(console.log('exit', code)));
    });
  }
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: RUNS.length,
} satisfies ParityCase;
