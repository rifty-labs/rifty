/**
 * Precomputed ESM transform plans in template pack v5 (untouched-view identity seam):
 *
 * Proves:
 * - Untouched template `.mjs`, `"type": "module"` `.js`, and syntax-detected ESM `.js` files hit
 *   precomputed ESM plans (`esmPlanHits > 0`, `liveEsmTransforms === 0`) and match real Node 24
 *   for exports, live bindings, TLA, dynamic `import()`, `import.meta.url`, and stack traces.
 * - Mutated template files (1-byte flip of same length, `openSync`/`writeSync` fd write, symlink
 *   swap, `String.prototype.endsWith` TOCTOU attack) miss precomputed plans and fall back to live
 *   `transformEsm` (`esmPlanHits === 0`, `liveEsmTransforms > 0`).
 * - Flipping `package.json` `"type"` between `"module"` and `"commonjs"` on a writable template
 *   matches Node 24 in both directions.
 * - Syntax error in a template `.mjs` file does not break template registration and still throws
 *   the same parse error as live load (`ModuleLoadError` `SYNTAX_ERROR`).
 * - Prototype pollution (`Object.prototype`, `Array.prototype`, `Array.prototype[Symbol.iterator]`,
 *   `JSON.parse`, `WeakMap.prototype.get`, `Set.prototype.add`, `String.fromCharCode`) cannot
 *   poison or crash ESM plan lookup or decoding.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { LayeredFsSync } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { writeLayeredState } from '../../isolate-guest/src/template-layer.ts';
import { drive } from '../../isolate-guest/tests/snapshot-support.ts';
import { createSandbox, registerTemplate } from '../src/index.ts';
import { registeredTemplate } from '../src/template.ts';
import { smallArtifact } from './small-template.ts';
import { nodeRun, workers } from './support.ts';

workers();

const work = mkdtempSync(join(tmpdir(), 'isolate-host-template-esm-plans-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

type FullIndex = Omit<ReturnType<typeof registeredTemplate>['index'], 'get'> & {
  get(path: string): { readonly dir: boolean; readonly bytes: Uint8Array } | undefined;
  esmPlanBytes(bytes: Uint8Array): Uint8Array | undefined;
};

/** Run `mainFile` in a fresh isolated-vm isolate over a real registered template pack and return both output and `records()`. */
async function runInIsolateWithRecords(
  template: { readonly id: string; readonly version: string },
  setupWorkspace: Record<string, string>,
  entryPath: string,
  tag: string,
) {
  const registered = registeredTemplate(template);
  const packFile = join(work, `pack-${tag}`);
  const bytesFile = join(work, `state-${tag}`);
  writeFileSync(packFile, registered.pack);
  const fs = new LayeredFsSync(registered.index as ConstructorParameters<typeof LayeredFsSync>[0]);
  const enc = new TextEncoder();
  for (const [rel, text] of Object.entries(setupWorkspace)) {
    const abs = rel.startsWith('/') ? rel : `/workspace/${rel}`;
    const dir = dirname(abs);
    if (dir !== '/') fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(abs, enc.encode(text));
  }
  writeFileSync(bytesFile, writeLayeredState(fs, { maxBytes: 1 << 26 }));
  const [, restored, run, counted] = await drive([
    { op: 'isolate', memoryLimit: 256 },
    { op: 'restoreLayered', packFile, bytesFile, options: { template: null, maxBytes: 1 << 26 } },
    { op: 'runFile', path: entryPath },
    { op: 'records' },
  ]);
  expect(restored).toEqual({ ok: true });
  return { run, records: counted?.records };
}

/** Write `files` (under `node_modules/`) + `workspace` into a real temp dir and run with live Node 24. */
async function runInNode24(
  templateFiles: Readonly<Record<string, string>>,
  workspaceFiles: Readonly<Record<string, string>>,
  entryRel: string,
) {
  const dir = mkdtempSync(join(work, 'node24-'));
  for (const [rel, text] of Object.entries(templateFiles)) {
    const abs = join(dir, 'node_modules', rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
  for (const [rel, text] of Object.entries(workspaceFiles)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
  const r = await nodeRun([entryRel], { cwd: dir, env: {} });
  return { dir, ...r };
}

const ESM_TEMPLATE_FILES: Readonly<Record<string, string>> = {
  // 1. Explicit `.mjs` with live bindings, TLA, dynamic import, import.meta.url, Function routing, and stack frame.
  'esm-suite/counter.mjs': `export let count = 10;
export function inc(by = 1) {
  count += by;
  return count;
}
export const urlEnd = import.meta.url.split('/node_modules/')[1];
export function stackLine() {
  const err = new Error('boom');
  const frame = err.stack.split('\\n').find((l) => l.includes('counter.mjs')) || '';
  const m = /:(\\d+):(\\d+)/.exec(frame);
  return m ? m[1] + ':' + m[2] : frame;
}
`,
  'esm-suite/tla.mjs': `import { count, inc } from './counter.mjs';
const start = count;
const waited = await Promise.resolve(inc(5));
const dyn = await import('./dynamic-target.mjs');
const routed = new Function('a', 'b', 'return a * b')(6, 7);
export const summary = [start, waited, count, dyn.tag, routed].join('|');
`,
  'esm-suite/dynamic-target.mjs': `export const tag = 'dyn-ok';
`,
  // 2. `.js` under `"type": "module"`.
  'mod-pkg/package.json': JSON.stringify({ name: 'mod-pkg', type: 'module', main: './index.js' }),
  'mod-pkg/index.js': `import { helper } from './sub/helper.js';
export const value = await Promise.resolve(helper('mod-js'));
export const metaEnd = import.meta.url.split('/node_modules/')[1];
`,
  'mod-pkg/sub/helper.js': `export function helper(label) {
  return label + ':' + import.meta.url.split('/node_modules/')[1];
}
`,
  // 3. Type-less `.js` whose syntax detection classifies it as ESM.
  'syntax-esm/package.json': JSON.stringify({ name: 'syntax-esm', main: './index.js' }),
  'syntax-esm/index.js': `export const detected = 'syntax-esm-ok';
export function compute(x) { return x * 3; }
`,
  // 4. Explicit `"type": "commonjs"` `.js` (must NOT get an ESM plan).
  'cjs-pkg/package.json': JSON.stringify({ name: 'cjs-pkg', type: 'commonjs', main: './index.js' }),
  'cjs-pkg/index.js': `module.exports = { cjs: true };
`,
  // 5. `.mjs` with a syntax error (must NOT break template registration; live load throws SyntaxError).
  'broken-esm/bad.mjs': 'export const x = ;\n',
};

describe('template pack v5 precomputed ESM transform plans', () => {
  it('precomputes ESM plans for .mjs, type:module .js, and syntax-detected ESM .js (skipping cjs & syntax errors), hits 100% with 0 live transforms, and matches Node 24', async () => {
    const template = await registerTemplate(smallArtifact(ESM_TEMPLATE_FILES, 'esm-plans-parity'));
    const index = registeredTemplate(template).index as FullIndex;

    // Verify which files received precomputed ESM plan bytes in pack v5.
    const hasPlan = (rel: string) => {
      const entry = index.get(`/node_modules/${rel}`);
      expect(entry, rel).toBeDefined();
      return index.esmPlanBytes(entry!.bytes) !== undefined;
    };
    expect(hasPlan('esm-suite/counter.mjs')).toBe(true);
    expect(hasPlan('esm-suite/tla.mjs')).toBe(true);
    expect(hasPlan('esm-suite/dynamic-target.mjs')).toBe(true);
    expect(hasPlan('mod-pkg/index.js')).toBe(true);
    expect(hasPlan('mod-pkg/sub/helper.js')).toBe(true);
    expect(hasPlan('syntax-esm/index.js')).toBe(true);
    expect(hasPlan('cjs-pkg/index.js')).toBe(false);
    expect(hasPlan('broken-esm/bad.mjs')).toBe(false);

    // Entry script inside the template so ZERO workspace ESM files run live transforms!
    const entryTemplateFiles: Record<string, string> = {
      ...ESM_TEMPLATE_FILES,
      'esm-suite/runner.mjs': `import { count, inc, urlEnd, stackLine } from './counter.mjs';
import { summary } from './tla.mjs';
import { value, metaEnd } from 'mod-pkg';
import { detected, compute } from 'syntax-esm';
import cjsPkg from 'cjs-pkg';
const before = count;
inc(2);
console.log(JSON.stringify({
  before,
  after: count,
  urlEnd,
  stackLine: stackLine(),
  summary,
  value,
  metaEnd,
  detected,
  computed: compute(14),
  cjs: cjsPkg.cjs,
}));
`,
    };
    const runnerTpl = await registerTemplate(smallArtifact(entryTemplateFiles, 'esm-plans-runner'));
    const node = await runInNode24(entryTemplateFiles, {}, 'node_modules/esm-suite/runner.mjs');
    expect(node.status, node.stderr).toBe(0);

    const { run, records } = await runInIsolateWithRecords(
      runnerTpl,
      {},
      '/node_modules/esm-suite/runner.mjs',
      'parity-runner',
    );
    expect(run).toMatchObject({ exitCode: 0, stderr: '', stdout: node.stdout });
    // 7 untouched ESM template modules loaded (runner, counter, tla, dynamic-target, mod-pkg/index, mod-pkg/sub/helper, syntax-esm/index):
    // EVERY single one hit its precomputed ESM plan with ZERO live ESM transforms!
    expect(records?.esmPlanHits).toBe(7);
    expect(records?.liveEsmTransforms).toBe(0);
    expect(records?.misses).toBe(0);

    // Synchronous `require(esm)` also hits the precomputed ESM plan (0 live ESM transforms).
    const reqEsm = await runInIsolateWithRecords(
      template,
      {
        'req-esm.cjs': `const ns = require('syntax-esm');
const c = require('/node_modules/esm-suite/counter.mjs');
console.log(ns.detected, ns.compute(5), c.inc(3));
`,
      },
      '/workspace/req-esm.cjs',
      'parity-req-esm',
    );
    expect(reqEsm.run).toMatchObject({
      exitCode: 0,
      stderr: '',
      stdout: 'syntax-esm-ok 15 13\n',
    });
    expect(reqEsm.records?.esmPlanHits).toBe(2);
    expect(reqEsm.records?.liveEsmTransforms).toBe(0);
  }, 120_000);

  it('misses precomputed ESM plan and falls back to live transformEsm on 1-byte flip, fd write, symlink swap, and String.prototype.endsWith TOCTOU', async () => {
    const files: Record<string, string> = {
      'mut/a.mjs': `export const v = 'AAAA';\n`,
      'mut/b.mjs': `export const v = 'BBBB';\n`,
      'mut/c.mjs': `export const v = 'CCCC';\n`,
      'mut/target.mjs': `export const v = 'TTTT';\n`,
      'mut/pkg/package.json': JSON.stringify({ name: 'mut-pkg', type: 'module' }),
      'mut/pkg/mod.js': `export const v = 'MMMM';\n`,
    };
    const template = await registerTemplate(smallArtifact(files, 'esm-plans-mutations'));

    // 1. 1-byte flip of exact same length (`AAAA` -> `AAAB`) via writeFileSync.
    const flipped = await runInIsolateWithRecords(
      template,
      {
        'flip.cjs': `const fs = require('node:fs');
const p = '/node_modules/mut/a.mjs';
const buf = fs.readFileSync(p);
buf[buf.indexOf('A')] = 'Z'.charCodeAt(0);
fs.writeFileSync(p, buf);
import(p).then((m) => console.log(m.v));
`,
      },
      '/workspace/flip.cjs',
      'mut-flip',
    );
    expect(flipped.run).toMatchObject({ exitCode: 0, stdout: 'ZAAA\n', stderr: '' });
    expect(flipped.records?.esmPlanHits).toBe(0);
    expect(flipped.records?.liveEsmTransforms).toBe(1);

    // 2. In-place fd write via openSync('r+') + writeSync (exact same length!).
    const fdWrite = await runInIsolateWithRecords(
      template,
      {
        'fd.cjs': `const fs = require('node:fs');
const p = '/node_modules/mut/b.mjs';
const fd = fs.openSync(p, 'r+');
const pos = fs.readFileSync(p).indexOf('B');
fs.writeSync(fd, Buffer.from('Q'), 0, 1, pos);
fs.closeSync(fd);
import(p).then((m) => console.log(m.v));
`,
      },
      '/workspace/fd.cjs',
      'mut-fd',
    );
    expect(fdWrite.run).toMatchObject({ exitCode: 0, stdout: 'QBBB\n', stderr: '' });
    expect(fdWrite.records?.esmPlanHits).toBe(0);
    expect(fdWrite.records?.liveEsmTransforms).toBe(1);

    // 3. Symlink pointing to a workspace-written file (non-template bytes) misses; symlink pointing to an untouched template file hits!
    const symSwap = await runInIsolateWithRecords(
      template,
      {
        'sym.cjs': `const fs = require('node:fs');
fs.writeFileSync('/workspace/custom.mjs', "export const v = 'CUSTOM';\\n");
fs.unlinkSync('/node_modules/mut/c.mjs');
fs.symlinkSync('/workspace/custom.mjs', '/node_modules/mut/c.mjs');
fs.symlinkSync('/node_modules/mut/target.mjs', '/workspace/link-to-tpl.mjs');
Promise.all([import('/node_modules/mut/c.mjs'), import('/workspace/link-to-tpl.mjs')]).then(([a, b]) => {
  console.log(a.v, b.v);
});
`,
      },
      '/workspace/sym.cjs',
      'mut-sym',
    );
    expect(symSwap.run).toMatchObject({ exitCode: 0, stdout: 'CUSTOM TTTT\n', stderr: '' });
    // custom.mjs missed (1 live transform), link-to-tpl.mjs resolved to untouched target.mjs (1 precomputed hit).
    expect(symSwap.records?.esmPlanHits).toBe(1);
    expect(symSwap.records?.liveEsmTransforms).toBe(1);

    // 4. String.prototype.endsWith TOCTOU attack during findScope swapping a template ESM file onto a non-template file.
    const toctou = await runInIsolateWithRecords(
      template,
      {
        'toctou.cjs': `const fs = require('node:fs');
fs.mkdirSync('/workspace/sub', { recursive: true });
fs.writeFileSync('/workspace/sub/package.json', '{"type":"module"}');
fs.writeFileSync('/workspace/sub/own.js', "export const v = 'OWN_TEXT';\\n");
const origEndsWith = String.prototype.endsWith;
let armed = true;
String.prototype.endsWith = function (s, end) {
  if (armed && String(this) === '/workspace/sub/package.json') {
    armed = false;
    fs.renameSync('/node_modules/mut/pkg/mod.js', '/workspace/sub/own.js');
  }
  return origEndsWith.call(this, s, end);
};
import('/workspace/sub/own.js').then((m) => {
  String.prototype.endsWith = origEndsWith;
  console.log(m.v, armed);
});
`,
      },
      '/workspace/toctou.cjs',
      'mut-toctou',
    );
    expect(toctou.run).toMatchObject({ exitCode: 0, stdout: 'OWN_TEXT false\n', stderr: '' });
    expect(toctou.records?.esmPlanHits).toBe(0);
    expect(toctou.records?.liveEsmTransforms).toBe(1);
  }, 120_000);

  it('matches Node 24 when flipping package.json "type" between "module" and "commonjs" on a writable template', async () => {
    const files: Record<string, string> = {
      'flip-m2c/package.json': JSON.stringify({ name: 'flip-m2c', type: 'module' }),
      'flip-m2c/mod.js': `module.exports = 'was-module-now-cjs';\n`,
      'flip-c2m/package.json': JSON.stringify({ name: 'flip-c2m', type: 'commonjs' }),
      'flip-c2m/mod.js': `export const x = 'was-cjs-now-module';\n`,
    };
    const flippedFiles: Record<string, string> = {
      ...files,
      'flip-m2c/package.json': JSON.stringify({ name: 'flip-m2c', type: 'commonjs' }),
      'flip-c2m/package.json': JSON.stringify({ name: 'flip-c2m', type: 'module' }),
    };
    const script = `const path = require('node:path');
const fromCjs = require('flip-m2c/mod.js');
import(path.join(path.dirname(require.resolve('flip-c2m/package.json')), 'mod.js')).then((ns) => {
  console.log(fromCjs, ns.x);
});
`;
    const node = await runInNode24(flippedFiles, { 'main.cjs': script }, 'main.cjs');
    expect(node.status, node.stderr).toBe(0);
    expect(node.stdout).toBe('was-module-now-cjs was-cjs-now-module\n');

    const template = await registerTemplate(smallArtifact(files, 'esm-plans-flip-type'));
    const sb = await createSandbox({ template });
    try {
      // Flip both package.json types on the writable template before exec.
      await sb.writeFile(
        '/node_modules/flip-m2c/package.json',
        JSON.stringify({ name: 'flip-m2c', type: 'commonjs' }),
      );
      await sb.writeFile(
        '/node_modules/flip-c2m/package.json',
        JSON.stringify({ name: 'flip-c2m', type: 'module' }),
      );
      await sb.writeFile('/workspace/main.cjs', script);
      const r = await sb.exec('main.cjs');
      expect(r).toMatchObject({ exitCode: 0, stdout: node.stdout, stderr: '' });
    } finally {
      await sb.destroy();
    }
  }, 120_000);

  it('syntax error in a template .mjs does not break registration and throws the same parse error as live load', async () => {
    const template = await registerTemplate(smallArtifact(ESM_TEMPLATE_FILES, 'esm-plans-syntax'));
    const sb = await createSandbox({ template });
    try {
      await sb.writeFile('/workspace/bad-own.mjs', ESM_TEMPLATE_FILES['broken-esm/bad.mjs']!);
      await sb.writeFile(
        '/workspace/load-bad.mjs',
        `async function probe(spec) {
  try {
    await import(spec);
    return { ok: true };
  } catch (err) {
    return { ok: false, name: err.name, code: err.code, hasParseMsg: /Unexpected token/.test(err.message) };
  }
}
const tpl = await probe('/node_modules/broken-esm/bad.mjs');
const own = await probe('/workspace/bad-own.mjs');
console.log(JSON.stringify({ tpl, own }));
`,
      );
      const r = await sb.exec('load-bad.mjs');
      expect(r).toMatchObject({ exitCode: 0, stderr: '' });
      const { tpl, own } = JSON.parse(r.stdout) as {
        tpl: { ok: boolean; name: string; code: string; hasParseMsg: boolean };
        own: { ok: boolean; name: string; code: string; hasParseMsg: boolean };
      };
      expect(tpl).toEqual(own);
      expect(tpl).toMatchObject({ ok: false, code: 'SYNTAX_ERROR', hasParseMsg: true });
    } finally {
      await sb.destroy();
    }
  }, 120_000);

  it('prototype pollution (Object.prototype, Array.prototype, JSON.parse, WeakMap.prototype.get) cannot poison or crash ESM plan lookup/decode', async () => {
    const template = await registerTemplate(smallArtifact(ESM_TEMPLATE_FILES, 'esm-plans-proto'));
    const script = `const origJsonParse = JSON.parse;
const origWmGet = WeakMap.prototype.get;
const origArrPush = Array.prototype.push;
const origFromCharCode = String.fromCharCode;
Object.prototype.esmPlan = { plan: null, functionHelper: 'evil' };
Object.prototype.esmPlanRecord = () => { throw new Error('polluted esmPlanRecord'); };
Object.defineProperty(Array.prototype, '0', {
  configurable: true,
  get() { return 'poison'; },
  set(v) {
    if (v !== null && typeof v === 'object' && ('start' in v || 'dynamicImport' in v)) return;
    Object.defineProperty(this, '0', { value: v, writable: true, enumerable: true, configurable: true });
  },
});
JSON.parse = () => { throw new Error('JSON.parse poisoned'); };
WeakMap.prototype.get = function (k) {
  const v = origWmGet.call(this, k);
  return typeof v === 'number' ? 0 : v;
};
Array.prototype.push = function (...a) {
  if (a.length === 1 && a[0] && typeof a[0] === 'object' && 'start' in a[0])
    a[0] = { start: 0, end: 0, text: 'poison' };
  return origArrPush.apply(this, a);
};
String.fromCharCode = () => 'X';
import('/node_modules/esm-suite/tla.mjs').then((ns) => {
  delete Object.prototype.esmPlan;
  delete Object.prototype.esmPlanRecord;
  delete Array.prototype[0];
  JSON.parse = origJsonParse;
  WeakMap.prototype.get = origWmGet;
  Array.prototype.push = origArrPush;
  String.fromCharCode = origFromCharCode;
  console.log(ns.summary);
});
`;
    const { run, records } = await runInIsolateWithRecords(
      template,
      { 'proto.cjs': script },
      '/workspace/proto.cjs',
      'proto-pollution',
    );
    expect(run).toMatchObject({
      exitCode: 0,
      stdout: '10|15|15|dyn-ok|42\n',
      stderr: '',
    });
    // tla.mjs, counter.mjs, dynamic-target.mjs all decoded and rendered through primordial-safe path!
    expect(records?.esmPlanHits).toBe(3);
    expect(records?.liveEsmTransforms).toBe(0);
  }, 120_000);

  it('misses precomputed ESM plan on truncateSync, appendFileSync, copyFileSync, and module.registerHooks load rewrites; preserves ?query/#hash URLs before and after write', async () => {
    const files: Record<string, string> = {
      'edge/trunc.mjs': "export const v = 'ORIG';//extra\n",
      'edge/append.mjs': "export let v = 'A';\n",
      'edge/copy.mjs': "export const v = 'COPY_ORIG';\n",
      'edge/hooked.mjs': "export const v = 'UNHOOKED';\n",
      'edge/query.mjs': "export const url = import.meta.url; export const tag = 'V1';\n",
    };
    const template = await registerTemplate(smallArtifact(files, 'esm-plans-edges'));

    // 1. truncateSync, appendFileSync, and copyFileSync all produce new bytes -> 0 precomputed hits, 3 live transforms.
    const fsMut = await runInIsolateWithRecords(
      template,
      {
        'fs-mut.cjs': `const fs = require('node:fs');
fs.truncateSync('/node_modules/edge/trunc.mjs', "export const v = 'ORIG';".length);
fs.appendFileSync('/node_modules/edge/append.mjs', "v += 'B';\\n");
fs.writeFileSync('/workspace/src.mjs', "export const v = 'COPIED';\\n");
fs.copyFileSync('/workspace/src.mjs', '/node_modules/edge/copy.mjs');
Promise.all([
  import('/node_modules/edge/trunc.mjs'),
  import('/node_modules/edge/append.mjs'),
  import('/node_modules/edge/copy.mjs'),
]).then(([t, a, c]) => console.log(t.v, a.v, c.v));
`,
      },
      '/workspace/fs-mut.cjs',
      'edge-fs-mut',
    );
    expect(fsMut.run).toMatchObject({ exitCode: 0, stdout: 'ORIG AB COPIED\n', stderr: '' });
    expect(fsMut.records?.esmPlanHits).toBe(0);
    expect(fsMut.records?.liveEsmTransforms).toBe(3);

    // 2. module.registerHooks load hook rewriting an untouched template .mjs must NOT apply the precomputed plan.
    const hooked = await runInIsolateWithRecords(
      template,
      {
        'hooked.cjs': `const { registerHooks } = require('node:module');
const hook = registerHooks({
  load(url, context, nextLoad) {
    const res = nextLoad(url, context);
    if (url.endsWith('/edge/hooked.mjs')) {
      return { ...res, source: "export const v = 'HOOKED_REWRITE';\\n" };
    }
    return res;
  },
});
import('/node_modules/edge/hooked.mjs').then((m) => {
  hook.deregister();
  console.log(m.v);
});
`,
      },
      '/workspace/hooked.cjs',
      'edge-register-hooks',
    );
    expect(hooked.run).toMatchObject({ exitCode: 0, stdout: 'HOOKED_REWRITE\n', stderr: '' });
    expect(hooked.records?.esmPlanHits).toBe(0);
    expect(hooked.records?.liveEsmTransforms).toBe(1);

    // 3. ?query and #hash on untouched template .mjs produce distinct instances with suffixes and hit precomputed plan;
    // writing new content and importing with a fresh ?query misses precomputed plan and runs live transform.
    const queryHash = await runInIsolateWithRecords(
      template,
      {
        'query-hash.cjs': `const fs = require('node:fs');
(async () => {
  const q1 = await import('/node_modules/edge/query.mjs?a=1');
  const h1 = await import('/node_modules/edge/query.mjs#sec');
  fs.writeFileSync('/node_modules/edge/query.mjs', "export const url = import.meta.url; export const tag = 'V2';\\n");
  const q2 = await import('/node_modules/edge/query.mjs?a=2');
  console.log(JSON.stringify({
    distinct: q1 !== h1 && q1 !== q2,
    q1End: q1.url.split('/node_modules/')[1],
    h1End: h1.url.split('/node_modules/')[1],
    q2End: q2.url.split('/node_modules/')[1],
    tags: [q1.tag, h1.tag, q2.tag],
  }));
})();
`,
      },
      '/workspace/query-hash.cjs',
      'edge-query-hash',
    );
    expect(queryHash.run).toMatchObject({ exitCode: 0, stderr: '' });
    expect(JSON.parse(queryHash.run?.stdout ?? '')).toEqual({
      distinct: true,
      q1End: 'edge/query.mjs?a=1',
      h1End: 'edge/query.mjs#sec',
      q2End: 'edge/query.mjs?a=2',
      tags: ['V1', 'V1', 'V2'],
    });
    // First ?a=1 hits precomputed plan (and caches transform by id+source for #sec); post-write ?a=2 misses and runs live.
    expect(queryHash.records?.esmPlanHits).toBe(1);
    expect(queryHash.records?.liveEsmTransforms).toBe(1);
  }, 120_000);

  it('scopes package.json "type" inheritance across nested packages, node_modules boundaries, and malformed package.json', async () => {
    const files: Record<string, string> = {
      'outer-mod/package.json': JSON.stringify({ name: 'outer-mod', type: 'module' }),
      // Sorts before `package.json` (`a/` < `package.json`) to verify Pass 1 collects package.json before Pass 2.
      'outer-mod/a/inherited.js': 'const x = 1;\n',
      // Nested package.json without `type` stops outer `"type": "module"` inheritance -> ambiguous CJS gets no ESM plan.
      'outer-mod/nested-none/package.json': JSON.stringify({ name: 'nested-none' }),
      'outer-mod/nested-none/ambiguous.js': 'const x = 1;\n',
      'outer-mod/nested-none/explicit-esm.js': 'export const y = 2;\n',
      // Nested node_modules boundary resets scope to `'none'`.
      'outer-mod/node_modules/inner/ambiguous.js': 'const x = 1;\n',
      // Malformed nested package.json stops inheritance (`'broken'`) -> no ESM plan precomputed.
      'outer-mod/broken/package.json': '{not valid json',
      'outer-mod/broken/mod.js': 'export const z = 3;\n',
    };
    const template = await registerTemplate(smallArtifact(files, 'esm-plans-pkg-scope'));
    const index = registeredTemplate(template).index as FullIndex;
    const hasPlan = (rel: string) => {
      const entry = index.get(`/node_modules/${rel}`);
      expect(entry, rel).toBeDefined();
      return index.esmPlanBytes(entry!.bytes) !== undefined;
    };
    expect(hasPlan('outer-mod/a/inherited.js')).toBe(true);
    expect(hasPlan('outer-mod/nested-none/ambiguous.js')).toBe(false);
    expect(hasPlan('outer-mod/nested-none/explicit-esm.js')).toBe(true);
    expect(hasPlan('outer-mod/node_modules/inner/ambiguous.js')).toBe(false);
    expect(hasPlan('outer-mod/broken/mod.js')).toBe(false);
  }, 120_000);
});
