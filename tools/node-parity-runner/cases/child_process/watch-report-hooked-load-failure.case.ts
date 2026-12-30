import type { ParityCase } from '../../src/types.ts';

// `node --watch` under `module.registerHooks`: a file whose load fails (types not strippable, a
// hook that throws on it) is still named to the watcher, so saving its fix restarts the program.
const FILES = {
  '/project/pass.mjs':
    "import {registerHooks} from 'node:module';registerHooks({load(u,c,n){return n(u,c)}})",
  '/project/strict.mjs':
    "import {registerHooks} from 'node:module';registerHooks({load(u,c,n){const r=n(u,c);if(String(r.source??'').includes('@@'))throw new SyntaxError('refused');return r}})",
  '/project/bad.ts': 'const x: = 1',
  '/project/routes.ts': 'export const r: = 2',
  '/project/viaroute.mjs': "import './routes.ts'",
  '/project/dynroute.mjs':
    "for(let i=0;i<2;i++)await import('./routes.ts').catch(()=>console.log('caught'))",
  '/project/at.mjs': 'export const a = 1; // @@',
  '/project/viaat.mjs': "import './at.mjs'",
};
const RUNS = [
  [['--import', './pass.mjs'], 'bad.ts'],
  [['--import', './pass.mjs'], 'viaroute.mjs'],
  [['--import', './pass.mjs'], 'dynroute.mjs'],
  [['--import', './strict.mjs'], 'at.mjs'],
  [['--import', './strict.mjs'], 'viaat.mjs'],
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
        stdio: ['ignore', 'pipe', 'ignore', 'ipc'],
      });
      child.stdout.on('data', (text) => console.log(String(text).trimEnd().replaceAll(root, '')));
      child.on('message', (message) => console.log(JSON.stringify(message).replaceAll(root, '')));
      child.on('close', (code) => done(console.log('exit', code)));
    });
  }
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: RUNS.length,
} satisfies ParityCase;
