import type { ParityCase } from '../../src/types.ts';

// `new Worker(source, { eval: true })`: the source runs as a script named `[worker eval]`, with the
// CommonJS bindings on the global object, module syntax as `-e`'s module; the thread ends as a file's does.
const c: ParityCase = {
  code: `
    const { Worker } = require('node:worker_threads');
    const run = (label, source, options, drive) =>
      new Promise((done) => {
        const worker = new Worker(source, { eval: true, ...options });
        const rows = [];
        worker.on('message', (message) => {
          rows.push('message:' + JSON.stringify(message));
          if (drive) drive(worker, message);
        });
        worker.on('error', (error) => rows.push('error:' + error.name + ':' + error.message));
        worker.on('exit', (code) => done(label + ' ' + rows.join(' ') + ' exit:' + code));
      });
    const post = (value) => "require('node:worker_threads').parentPort.postMessage(" + value + ');';
    (async () => {
      const rows = [];
      rows.push(await run('bindings', post(\`[
        process.argv.slice(1), __filename, __dirname, module.id, module.loaded, module.parent,
        module.filename === require('node:path').join(process.cwd(), '[worker eval]'),
        require.main === undefined, exports === module.exports, this === globalThis,
        typeof globalThis.require, process.mainModule === undefined,
        require('node:worker_threads').isMainThread, require('node:worker_threads').workerData,
      ]\`), { workerData: { n: 1 } }));
      rows.push(await run('empty', ''));
      rows.push(await run('exit', 'process.exit(3)'));
      rows.push(await run('exitCode', 'process.exitCode = 4'));
      rows.push(await run('throw', "throw new TypeError('t')"));
      rows.push(await run('reject', "Promise.reject(new Error('r'))"));
      rows.push(await run('syntax', 'let = ;'));
      rows.push(await run('caught', "process.on('uncaughtException', (e) => {" + post('e.message') + "}); throw new Error('c')"));
      rows.push(await run('miss', "try { require('./nope') } catch (e) {" + post("[e.code, e.message.replace(module.filename, 'FILE')]") + '}'));
      rows.push(await run('import', "import('node:os').then((os) => " + post("os.default === require('node:os')").slice(0, -1) + ')'));
      rows.push(await run('import file', "import('./dep.mjs').then((dep) => " + post('dep.default').slice(0, -1) + ')'));
      rows.push(await run('import miss', "import('./nope.mjs').catch((e) => " + post("typeof e.code").slice(0, -1) + ')'));
      rows.push(await run('callsite', '\\nError.prepareStackTrace = (_, sites) => sites; const [s] = new Error().stack; ' + post('[s.getFileName(), s.isEval(), String(s.getEvalOrigin()), s.getFunctionName(), String(s)]')));
      rows.push(await run('stack', "function f() { return new Error('x').stack.split('\\\\n')[1].trim(); }\\n" + post('f()')));
      rows.push(await run('relative', post("require('./dep.cjs')")));
      rows.push(await run('hashbang', '#!/usr/bin/env node\\n' + post("'hb'")));
      rows.push(await run('truthy', post("'ran'"), { eval: 1 }));
      rows.push(await run('preload', post('globalThis.PRE'), { execArgv: ['-r', './pre.cjs'] }));
      rows.push(await run('check', post("'ran'"), { execArgv: ['--check'] }));
      rows.push(await run('commonjs', 'import "node:fs"', { execArgv: ['--input-type=commonjs'] }));
      const typed = 'const a: number = 2; ' + post('[a, typeof require]');
      const lowered = 'enum A { B = 3 } ' + post('A.B');
      const flags = (...execArgv) => ({ execArgv });
      rows.push(await run('typed', typed));
      rows.push(await run('typed input type', typed, flags('--input-type=commonjs-typescript')));
      rows.push(await run('typed commonjs', typed, flags('--input-type=commonjs')));
      rows.push(await run('typed off', typed, flags('--no-strip-types')));
      rows.push(await run('enum', lowered));
      rows.push(await run('enum commonjs', lowered, flags('--input-type=commonjs-typescript')));
      rows.push(await run('enum transformed', lowered, flags('--experimental-transform-types', '--no-warnings')));
      const m = "import { parentPort, workerData, isMainThread } from 'node:worker_threads'; ";
      const send = (value) => 'parentPort.postMessage(' + value + ');';
      const meta = '[import.meta.url.split("/").pop(), import.meta.main, typeof require, process.argv.slice(1), isMainThread, workerData]';
      rows.push(await run('module', m + "import dep from './dep.mjs'; await null; " + send('[dep]') + send(meta), { workerData: [1] }));
      rows.push(await run('module throw', m + "throw new RangeError('m')"));
      rows.push(await run('module reject', m + "Promise.reject(new Error('mr'))"));
      rows.push(await run('module caught', m + "process.on('uncaughtException', (e, origin) => " + send('[e.message, origin]').slice(0, -1) + "); throw new Error('mc')"));
      rows.push(await run('module exit', m + 'process.exit(5)'));
      rows.push(await run('module waits', m + 'await new Promise((r) => setTimeout(r, 20)); ' + send("'late'")));
      rows.push(await run('module stalls', m + 'await new Promise(() => {})', { stderr: true }));
      rows.push(await run('module echo', m + "parentPort.on('message', (x) => parentPort.postMessage(x + 1)); " + send("'up'"), {}, (worker, message) => (message === 'up' ? worker.postMessage(1) : worker.terminate())));
      rows.push(await run('module preload', m + send('globalThis.PRE'), { execArgv: ['-r', './pre.cjs'] }));
      rows.push(await run('module typed', m + 'const a: number = 2; ' + send('a')));
      // No module syntax: only the flag makes it one.
      const plain = "import('node:worker_threads').then(({ parentPort }) => parentPort.postMessage([typeof require, process.argv.slice(1)]))";
      rows.push(await run('module flag', plain, flags('--input-type=module')));
      rows.push(await run('module flag typed', plain, flags('--input-type=module-typescript')));
      rows.push(await run('module --import', m + send('globalThis.IMP ?? null'), flags('--import', './imp.mjs')));
      rows.push(await run('module typed --import', m + 'const a: any = globalThis.IMP; ' + send('a ?? null'), flags('--import', './imp.mjs')));
      rows.push(await run('module --import throws', m + send("'ran'"), flags('--import', './imp-throws.mjs')));
      rows.push(await run('script --import', post('globalThis.IMP ?? null'), flags('--import', './imp.mjs')));
      rows.push(await run('echo',
        "const { parentPort } = require('node:worker_threads');" +
        "parentPort.on('message', (m) => { parentPort.postMessage(m * 2); }); parentPort.postMessage('up');",
        {},
        (worker, message) => (message === 'up' ? worker.postMessage(21) : worker.terminate()),
      ));
      for (const script of [5, new URL('file:///x.js')]) {
        try { new Worker(script, { eval: true }); } catch (e) { rows.push(e.code + ' ' + e.message); }
      }
      console.log(rows.join('\\n'));
    })();
  `,
  setup: {
    files: {
      'imp.mjs': "globalThis.IMP = 'imp';\n",
      'imp-throws.mjs': "throw new Error('preload');\n",
      'dep.mjs': "import { sep } from 'node:path';\nexport default 'esm' + sep;\n",
      'pre.cjs': `globalThis.PRE = ['preload'];
Promise.resolve().then(() => PRE.push('microtask'));
process.nextTick(() => PRE.push('tick'));
`,
      'dep.cjs': "module.exports = ['dep', module.parent.id, module.parent.children.length];\n",
    },
  },
  kind: 'worker-env',
  expectedPhysicalWorkers: 44,
};

export default c;
