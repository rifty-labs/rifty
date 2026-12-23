import type { ParityCase } from '../../src/types.ts';

/**
 * `options.cwd` as Node's `getValidatedPath` reads it: a `file:` URL (`new URL('.', import.meta.url)`,
 * the ES module idiom) starts the child there, percent-decoded, on every async route; other URLs
 * and values throw before a start. `fork` takes its module as a URL and its options without an args
 * array too. `execSync`: `exec-sync-cwd-url`.
 */
export default {
  setup: {
    files: {
      'project/a b/where.js':
        "console.log(require('node:path').basename(process.cwd()), process.argv.slice(2).join('|'));\nprocess.disconnect?.();\n",
      'project/49.js': "console.log('49');\nprocess.disconnect();\n",
      'project/where.js': "console.log('parent dir');\n",
    },
  },
  cwd: '/project',
  code: `
const cp = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { Buffer } = require('node:buffer');
const base = pathToFileURL(process.cwd() + '/');
const cwd = new URL('a%20b/', base);
const like = { href: cwd.href, protocol: 'file:', hostname: '', pathname: cwd.pathname };
const ended = (child) => new Promise((resolve) => {
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.on('error', (e) => resolve('error ' + e.code));
  child.on('close', (code) => resolve(code + ' ' + out.trim()));
});
const attempt = (label, call) => {
  try {
    call();
    console.log(label, 'no throw');
  } catch (e) {
    // The host error's text ends with the platform (backlog runtime-js/file-url-host-error-platform).
    console.log(label, e.name, e.code, e.code === 'ERR_INVALID_FILE_URL_HOST' ? '' : e.message);
  }
};
(async () => {
  console.log('exec', await ended(cp.exec('node where.js 1', { cwd })));
  console.log('execFile', await ended(cp.execFile('node', ['where.js', '1'], { cwd })));
  console.log('spawn', await ended(cp.spawn('node', ['where.js', '1'], { cwd })));
  console.log('spawn shell', await ended(cp.spawn('node where.js 1', { cwd, shell: true })));
  console.log('spawn URL-like', await ended(cp.spawn('node', ['where.js'], { cwd: like })));
  console.log('fork', await ended(cp.fork('where.js', ['1'], { cwd, silent: true })));
  console.log('fork options', await ended(cp.fork('where.js', { cwd, silent: true })));
  console.log('fork null', await ended(cp.fork('where.js', null, { cwd, silent: true })));
  console.log('fork module URL', await ended(cp.fork(new URL('where.js', cwd), ['1'], { silent: true })));
  console.log('fork module Buffer', await ended(cp.fork(Buffer.from('where.js'), { cwd, silent: true })));
  console.log('fork module Uint8Array', await ended(
    cp.fork(new Uint8Array(Buffer.from('1')), { cwd: base, silent: true })));
  const module = Buffer.from('where.js');
  const unstarted = cp.fork(module, [], { cwd: 'absent', silent: true, execArgv: [] });
  console.log('fork as given', await ended(unstarted), unstarted.spawnargs[1] === module, cp.fork.length);
  console.log('null', await ended(cp.spawn('node', ['where.js'], { cwd: null })));
  console.log('empty', await ended(cp.spawn('node', ['where.js'], { cwd: '' })));
  console.log('Buffer', await ended(cp.spawn('node', ['where.js'], { cwd: Buffer.from('a b') })));
  console.log('URL string', await ended(cp.spawn('node', ['where.js'], { cwd: cwd.href })));
  console.log('absent', await ended(cp.spawn('node', ['where.js'], { cwd: new URL('absent', base) })));
  console.log('spawnSync', cp.spawnSync('definitely-missing-cmd', { cwd }).error.code,
    cp.spawnSync('node', { cwd: new URL('where.js', base) }).error.code);
  const bad = {
    http: new URL('http://x/y'), host: new URL('file://host/x'), slash: new URL('file:///a%2Fb'),
    number: 5, object: {}, nul: 'a\\0b',
  };
  for (const [name, value] of Object.entries(bad)) {
    attempt('exec ' + name, () => cp.exec('node where.js', { cwd: value }));
    attempt('execFile ' + name, () => cp.execFile('node', ['where.js'], { cwd: value }));
    attempt('spawn ' + name, () => cp.spawn('node', ['where.js'], { cwd: value }));
    attempt('fork ' + name, () => cp.fork('where.js', { cwd: value }));
    attempt('spawnSync ' + name, () => cp.spawnSync('definitely-missing-cmd', { cwd: value }));
    attempt('fork module ' + name, () => { if (name !== 'object') cp.fork(value); else cp.fork({}); });
  }
  attempt('fork args', () => cp.fork('where.js', 'abc'));
  attempt('fork options', () => cp.fork('where.js', [], 'abc'));
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 14,
} satisfies ParityCase;
