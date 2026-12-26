import type { ParityCase } from '../../src/types.ts';

/**
 * `node` with no file, or `node -`, runs the program its stdin delivers: identity, argv,
 * CommonJS or ES module by syntax, exit statuses, the error reports, an empty input, and
 * stdin at its end for the program. Error reports: up to the first user frame (Node's own
 * frames follow it).
 */
export default {
  setup: {
    files: {
      'project/dep.cjs': 'module.exports = "cjs dep";',
      'project/dep.mjs': 'export default "esm dep"; export const n = 1;',
      'project/package.json': '{"imports":{"#dep":"./dep.mjs"}}',
    },
  },
  cwd: '/project',
  code: `
const cp = require('node:child_process');
const cwd = process.cwd();
const report = (text) => {
  const lines = text.replaceAll(cwd, '<cwd>').split('\\n');
  const frame = lines.findIndex((line) => /^\\s+at /.test(line));
  return frame === -1 ? lines.filter((line) => line && !line.startsWith('Node.js v')) : lines.slice(0, frame + (/\\[stdin\\]/.test(lines[frame]) ? 1 : 0)).filter(Boolean);
};
const run = (label, args, program, show = (err) => err, file = 'node') => new Promise((resolve) => {
  const child = cp.spawn(file, args);
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('close', (code, signal) => {
    console.log(label, JSON.stringify({ code, signal, out: out.replaceAll(cwd, '<cwd>'), err: show(err) }));
    resolve();
  });
  for (const chunk of [].concat(program)) child.stdin.write(chunk);
  child.stdin.end();
});
const identity = \`console.log(JSON.stringify([
  process.argv[0] === process.execPath, process.argv.slice(1), process.execArgv, __filename, __dirname, module.id, module.filename,
  module.parent, require.main, typeof module.paths, require('./dep.cjs'), typeof fs,
  this === globalThis, Object.keys(require.cache)]))\`;
const esm = \`import fs from 'node:fs';
import d, { n } from './dep.mjs';
import viaMap from '#dep';
console.log(JSON.stringify([typeof fs.readFileSync, d, n, viaMap, import.meta.url, import.meta.filename,
  import.meta.dirname, import.meta.main, process.argv.slice(1), typeof require, await 5]));\`;
(async () => {
  await run('bare', [], identity);
  await run('dash', ['-', 'a', '--b', '-v'], identity);
  await run('-- -', ['--', '-', 'a'], identity);
  await run('--', ['--'], identity);
  await run('empty name', ['', 'a'], identity);
  await run('chunks', ['-'], ['console.log("', Buffer.from([0xd0]), Buffer.from([0xbf]), '")\\n', 'console.log(2)']);
  await run('hashbang', ['-'], '#!/usr/bin/env node\\nconsole.log("hashbang")');
  await run('empty', [], '');
  await run('esm', ['-', 'a'], esm);
  await run('esm hashbang', ['-'], '#!/usr/bin/env node\\n' + esm);
  await run('tla', [], 'console.log(await 5)');
  await run('input-type module', ['--input-type=module'], 'console.log(typeof require, process.execArgv, import.meta.url)');
  await run('input-type module dash', ['--input-type=module', '-', 'x'], 'console.log(process.argv.slice(1))');
  await run('input-type commonjs', ['--input-type=commonjs', '-'], 'console.log(typeof require, process.execArgv)');
  await run('input-type commonjs esm', ['--input-type=commonjs', '-'], 'import "fs"', report);
  await run('tla unsettled', [], 'await new Promise(() => {}); import "fs"', (err) => err.split('\\n').slice(0, 2).map((l) => l.replaceAll(cwd, '<cwd>')));
  await run('exitCode', [], 'process.exitCode = 3');
  await run('exit', [], 'process.exit(4)');
  await run('esm exit', [], 'import "fs"; process.exit(5)');
  await run('throw', [], '\\nfunction f() { throw new Error("boom") }\\nsetTimeout(() => console.log("never"), 1);\\nthrow new Error("top")', report);
  await run('late throw', [], 'setTimeout(() => { throw new Error("late") }, 1)', (err) => report(err).slice(0, 4));
  await run('rejection', [], 'Promise.reject(new Error("rej"))', report);
  await run('syntax', [], 'let a = 1;\\nconst x = ;', report);
  await run('require miss', [], 'require("./nope")', (err) => err.replaceAll(cwd, '<cwd>').match(/Error: Cannot[^]*?\\[stdin\\]/)?.[0]);
  await run('esm throw', [], 'import "fs";\\nthrow new Error("esm boom")', (err) => /^Error: esm boom$/m.test(err));
  await run('esm handled', [], 'import "fs";\\nprocess.on("uncaughtException", (e, o) => console.log(e.message, o));\\nthrow new Error("handled")');
  await run('stdin at end', ['-'], 'const { stdin } = process;\\n' +
    'console.log(stdin.listenerCount("error"), stdin.readableEnded, JSON.stringify(require("fs").readFileSync(0, "utf8")));\\n' +
    'stdin.on("data", () => console.log("data")).on("end", () => console.log("end"));\\n' +
    '(async () => { let n = 0; for await (const c of stdin) n += c.length; console.log("read", n); })()');
  await run('-p', ['-p'], '1 + 2');
  await run('-p dash', ['-p', '-', 'a'], '[process.argv.length, __filename].join()');
  // Not module syntax: a lexical redeclaration of a CommonJS name (Node's eval has no wrapper).
  const redeclare = 'const module = 7, __dirname = "d"; console.log(module, __dirname, typeof require); __dirname';
  await run('redeclare', [], redeclare);
  await run('-e redeclare', ['-e', redeclare], '');
  await run('-p redeclare', ['-p', redeclare], '');
  // A script, not a module: "await" is a name.
  await run('await name', [], 'var await = 1; console.log(await, eval("42"))');
  // import() of a CommonJS program: from the cwd, in an async function, late, a miss.
  const dynamic = \`import('./dep.mjs').then((m) => console.log(m.default, m.n)).then(async () => {
  console.log(Object.keys(await import('./dep.cjs')), typeof (await import('node:fs')).readFileSync);
  setTimeout(() => import('./nope.mjs').catch((e) => console.log('miss', e instanceof Error)), 5);
});\`;
  await run('import()', ['-'], dynamic);
  await run('import() at a throw', [], 'import("./dep.mjs"); throw new Error("after import")', report);
  await run('import() commonjs', ['--input-type=commonjs', '-'], dynamic);
  await run('-e import()', ['-e', dynamic], '');
  // A broken module is reported as a module, not as an import outside one.
  await run('esm typo', [], '#!/usr/bin/env node\\nimport fs from "node:fs";\\nconsole.log(fs.existsSync("x");', (err) => /outside a module/.test(err));
  await run('esm then export', [], 'export function then() { throw new Error("not called") }\\nconsole.log("then")');
  // --input-type among the options in any order, its value attached or not.
  await run('input-type value', ['--input-type', 'module', '-', 'a'], 'console.log(typeof require, process.argv.slice(1), process.execArgv)');
  await run('input-type after -p', ['-p', '--input-type=commonjs'], '[typeof require, process.execArgv].join()');
  await run('input-type after -e', ['-e', 'console.log(JSON.stringify([typeof require, process.argv.slice(1), process.execArgv]))', '--input-type=module', '--', 'a'], '');
  // The same ES module entry from \`-e\`.
  await run('-e esm', ['-e', esm, 'a'], '');
  await run('-e module', ['--input-type=module', '-e', 'console.log(typeof require, import.meta.url)'], '');
  // stdin not a pipe: no program.
  await new Promise((resolve) => cp.spawn('node', [], { stdio: ['ignore', 'pipe', 'pipe'] })
    .on('close', (code) => { console.log('ignore', code); resolve(); }));
  // Through a shell.
  await run('sh', ['-c', 'node - q'], 'console.log(process.argv.slice(1))', undefined, 'sh');
  await new Promise((resolve) => cp.exec('echo "console.log(6 * 7)" | node', (error, stdout, stderr) => {
    console.log('exec', error, JSON.stringify([stdout, stderr]));
    resolve();
  }));
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 47,
} satisfies ParityCase;
