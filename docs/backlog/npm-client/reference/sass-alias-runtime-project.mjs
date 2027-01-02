// The project of sass-alias-runtime-node.mjs and sass-alias-runtime.spec.ts: `sass` is `npm:sass-embedded@<v>`, alone
// in devDependencies (as redis/RedisInsight@1a54db7b has it, 1.75.0). Probe, not a lane test.
export const VERSIONS = ['1.75.0', '1.100.0'];
/** Each version fresh; 1.75.0 also by `npm ci` on npm's lock (sass-alias-runtime-npm-lock-1.75.0.fixture). */
export const INSTALLS = [
  { version: '1.75.0', install: 'npm install', npmLock: false },
  { version: '1.75.0', install: 'npm ci', npmLock: true },
  { version: '1.100.0', install: 'npm install', npmLock: false },
];
export const manifest = (version) =>
  `{"name":"app","version":"1.0.0","devDependencies":{"sass":"npm:sass-embedded@${version}"}}\n`;
export const FILES = {
  'in.scss': `@use 'sass:color';
$brand: #336699;
.card { border: 1px solid $brand; color: color.scale($brand, $lightness: 20%); .title { font-weight: bold; } }
`,
  'probe.cjs': `let sass;
try { sass = require('sass'); } catch (e) { console.log('require threw', e.message.split('\\n')[0]); process.exit(2); }
console.log('info', JSON.stringify(sass.info));
try { console.log('compile', JSON.stringify(sass.compile('in.scss', { style: 'compressed' }).css)); }
catch (e) { console.log('compile threw', e.constructor.name, e.message.split('\\n')[0]); }
sass.compileAsync('in.scss', { style: 'compressed' }).then(
  (r) => console.log('compileAsync', JSON.stringify(r.css)),
  (e) => console.log('compileAsync threw', e.constructor.name, e.message.split('\\n')[0]),
);
`,
  // What the CLI of sass-embedded does with a failed execFileSync: \`if (error.code) throw error; else process.exitCode = error.status\`.
  'cause.cjs': `try { require('node:child_process').execFileSync(process.execPath, ['missing.js'], { stdio: 'inherit' }); }
catch (e) { console.log('execFileSync threw', e.name, 'code', e.code, 'status', e.status); }
`,
};
export const LINES = [
  'node probe.cjs',
  'npx sass --no-source-map in.scss',
  'node_modules/.bin/sass --version',
  'node cause.cjs',
];
/** One run, as every side prints it. */
export const block = (title, runs) =>
  `===== ${title}\n${runs
    .map(
      ({ line, exit, stdout, stderr }) =>
        `$ ${line}\nexit ${exit}\n--- stdout\n${stdout}--- stderr\n${stderr}`,
    )
    .join('\n')}\n`;
