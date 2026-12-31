import type { ParityCase } from '../../src/types.ts';

/**
 * A missed fs call's error in every form a program meets it (sync, callback, `fs.promises`, `await`,
 * a stream's `'error'`, `require` of a missing file, `process.chdir` to a missing directory, a
 * closed `FileHandle`): class and brand (`Error.isError`, `util.types.isNativeError`, the
 * prototype), own keys in order, fields, message, the stack's first line and whether the program's
 * own frame is in it: every row runs inside a named caller (`guestFrame`, `guestFrameCallback`
 * around a callback, `.then` or stream, `guestFrameAsync` around an `await`). And the misses a
 * program never sees thrown: `existsSync`, `throwIfNoEntry`.
 * Stack frames themselves are rifty's (`no-signal-stacks.test.ts` pins them per host). `require`
 * prints brand, code and stack only: its prototype and own names are rifty's (backlog
 * `runtime-js/module-not-found-error-shape`); a closed `fs.Dir` is left out (`runtime-js/fs-dir-closed-error-shape`).
 */
const c: ParityCase = {
  cwd: '/project',
  setup: { files: { 'project/f.txt': 'x' } },
  code: `
    const fs = require('node:fs');
    const util = require('node:util');
    const process = require('node:process');
    const cwd = (v) => (typeof v === 'string' ? v.replaceAll(process.cwd(), '<cwd>') : v);
    const show = (label, e) => {
      if (!e) return console.log(label, 'NO-ERROR');
      const head = String(e.stack).split('\\n');
      console.log(label, Error.isError(e), util.types.isNativeError(e), e instanceof Error,
        Object.getPrototypeOf(e) === Error.prototype, Object.getOwnPropertyNames(e).join(),
        e.code, e.errno, e.syscall, cwd(e.path), cwd(e.dest));
      console.log('  ', cwd(head[0]), '| own frame:', head.some((l) => /\\bguestFrame(Async|Callback)?\\b/.test(l)));
    };
    function guestFrame(f) { try { f(); } catch (e) { return e; } }
    async function guestFrameAsync(f) { try { await f(); } catch (e) { return e; } }
    show('statSync', guestFrame(() => fs.statSync('nope')));
    show('lstatSync', guestFrame(() => fs.lstatSync('nope/deeper')));
    show('readFileSync', guestFrame(() => fs.readFileSync('nope')));
    show('openSync', guestFrame(() => fs.openSync('f.txt/x')));
    show('mkdirSync -p', guestFrame(() => fs.mkdirSync('f.txt/x', { recursive: true })));
    show('renameSync', guestFrame(() => fs.renameSync('nope', 'other')));
    show('readdirSync', guestFrame(() => fs.readdirSync('nope')));
    show('opendirSync', guestFrame(() => fs.opendirSync('nope')));
    show('realpathSync', guestFrame(() => fs.realpathSync('nope')));
    show('accessSync', guestFrame(() => fs.accessSync('nope')));
    const missing = guestFrame(() => require('./nope.js'));
    console.log('require', Error.isError(missing), util.types.isNativeError(missing), missing.code,
      String(missing.stack).split('\\n')[0], String(missing.stack).includes('guestFrame'));
    show('chdir', guestFrame(() => process.chdir('nope')));
    console.log('existsSync', fs.existsSync('nope'), fs.existsSync('nope/'), fs.existsSync('f.txt/x'));
    console.log('throwIfNoEntry', fs.statSync('nope', { throwIfNoEntry: false }),
      fs.lstatSync('nope', { throwIfNoEntry: false }), fs.statSync('f.txt/x', { throwIfNoEntry: false }));
    function guestFrameCallback(run) { return new Promise((resolve) => run(resolve)); }
    const step = async (label, run) => show(label, await guestFrameCallback(run));
    (async () => {
      await step('cb stat', (done) => fs.stat('nope', done));
      await step('cb readFile', (done) => fs.readFile('nope', done));
      await step('cb mkdir', (done) => fs.mkdir('nope/a', done));
      await step('cb access', (done) => fs.access('nope', done));
      console.log('cb exists', await guestFrameCallback((done) => fs.exists('nope', done)));
      await step('promises.stat', (done) => fs.promises.stat('nope').then(() => done(null), done));
      await step('promises.open', (done) => fs.promises.open('nope').then(() => done(null), done));
      await step('promises.readdir', (done) => fs.promises.readdir('nope').then(() => done(null), done));
      show('await stat', await guestFrameAsync(() => fs.promises.stat('nope')));
      show('await open', await guestFrameAsync(() => fs.promises.open('nope')));
      show('await readdir', await guestFrameAsync(() => fs.promises.readdir('nope')));
      show('await readFile', await guestFrameAsync(() => fs.promises.readFile('nope')));
      show('await opendir', await guestFrameAsync(() => fs.promises.opendir('nope')));
      await step('readStream', (done) => fs.createReadStream('nope').on('error', done));
      await step('writeStream', (done) => fs.createWriteStream('nope/a').on('error', done));
      const fh = await fs.promises.open('f.txt');
      await fh.close();
      show('await FileHandle closed', await guestFrameAsync(() => fh.stat()));
    })();
  `,
  // Declared (backlog runtime-js/fs-promises-error-async-frame): an awaited fs.promises miss lacks
  // the awaiting program's `at async` frame in rifty's stack. Fewer than four rows = the case no
  // longer calls them from a named caller, or Node changed.
  nodeDeclared: (stdout) => {
    let rows = 0;
    const declared = stdout.replace(
      /^(await (?:stat|open|readdir|readFile) true .*\n.*\| own frame: )true$/gm,
      (_row, head: string) => {
        rows++;
        return `${head}false`;
      },
    );
    if (rows !== 4) throw new Error(`Node has the caller's frame in ${rows} of 4 declared rows`);
    return declared;
  },
};

export default c;
