// Throwaway feasibility probe (README §Candidates, code cache for the template's modules): a
// module compiled by the worker with V8's code cache, from a sync host callback the guest makes
// mid-`require` (re-entering its own isolate), against today's in-isolate `new Function` +
// indirect eval. Also what the guest would observe: the factory's `toString`, a stack frame's file
// and line, a syntax error's message. One big CJS file (docx's, 1 MB) and pdf-lib's whole cjs/.
//   node docs/backlog/distribution/reference/isolate-host-exec-phase-breakdown/code-cache-feasibility.mjs [n]
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../../../', import.meta.url));
const pkg = join(repo, 'packages/isolate-host');
const ivm = createRequire(join(pkg, 'x.cjs'))('isolated-vm');
const n = Number(process.argv[2] ?? 10);
const now = () => Number(process.hrtime.bigint()) / 1e6;
const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const files = (dir) =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.js') ? [p] : [];
  });
const sets = {
  'docx index.cjs': [realpathSync(join(pkg, 'node_modules/docx/dist/index.cjs'))],
  'pdf-lib cjs/': files(join(realpathSync(join(pkg, 'node_modules/pdf-lib')), 'cjs')),
};
const PARAMS = 'exports,require,module,__filename,__dirname';
const wrap = (src, file) => `(function(${PARAMS}){${src}\n})\n//# sourceURL=${file}`;

const caches = new Map();
async function trial(list, mode) {
  const iso = new ivm.Isolate({ memoryLimit: 512 });
  const ctx = await iso.createContext();
  const sources = list.map((f) => readFileSync(f, 'utf8'));
  await ctx.global.set('__sources', new ivm.ExternalCopy(sources).copyInto());
  await ctx.global.set('__files', new ivm.ExternalCopy(list).copyInto());
  // Host side: compile the wrapper as a Script with the cache, run it: its value is the factory.
  await ctx.global.set(
    '__hostCompile',
    new ivm.Callback((i) => {
      const file = list[i];
      const cachedData = caches.get(file);
      const script = iso.compileScriptSync(wrap(sources[i], file), {
        filename: file,
        ...(cachedData ? { cachedData } : { produceCachedData: true }),
      });
      if (!cachedData) caches.set(file, script.cachedData);
      // The factory lands in a slot the guest reads (a Reference cannot cross back as a function).
      script.runSync(ctx, { release: true });
      return cachedData && script.cachedDataRejected ? 'rejected' : 'ok';
    }),
  );
  const t0 = now();
  const r = await ctx.eval(
    `(() => {
      const out = [];
      for (let i = 0; i < __sources.length; i++) {
        let f;
        if (${JSON.stringify(mode)} === 'inIsolate') {
          new Function(${JSON.stringify(PARAMS)}, __sources[i] + '\\n//# sourceURL=' + __files[i]);
          f = (0, eval)('(function(${PARAMS}){' + __sources[i] + '\\n})\\n//# sourceURL=' + __files[i]);
        } else {
          out.push(__hostCompile(i));
        }
      }
      return out.filter((x) => x === 'rejected').length;
    })()`,
    { copy: true },
  );
  const ms = now() - t0;
  iso.dispose();
  return { ms, rejected: r };
}

// What the guest observes from a host-compiled Script vs today's eval: toString, stack, syntax error.
async function observe() {
  const iso = new ivm.Isolate({ memoryLimit: 64 });
  const ctx = await iso.createContext();
  const src = 'module.exports = function f() { return new Error("x").stack; };';
  const file = '/node_modules/m/index.js';
  await ctx.global.set('__slot', undefined);
  await ctx.global.set(
    '__hostCompile',
    new ivm.Callback((text) => {
      try {
        const s = iso.compileScriptSync(`__slot = (function(${PARAMS}){${text}\n})`, {
          filename: file,
        });
        s.runSync(ctx, { release: true });
        return 'ok';
      } catch (e) {
        return `host threw: ${e.name}: ${e.message}`;
      }
    }),
  );
  const r = await ctx.eval(
    `(() => {
      const m1 = { exports: {} };
      (0, eval)('__slot = (function(${PARAMS}){' + ${JSON.stringify(src)} + '\\n})\\n//# sourceURL=${file}');
      __slot(m1.exports, null, m1);
      const evalStack = m1.exports().split('\\n').slice(0, 2).join(' / ');
      const evalText = __slot.toString().slice(0, 40);
      __hostCompile(${JSON.stringify(src)});
      const m2 = { exports: {} };
      __slot(m2.exports, null, m2);
      const hostStack = m2.exports().split('\\n').slice(0, 2).join(' / ');
      const hostText = __slot.toString().slice(0, 40);
      let evalSyntax;
      try { (0, eval)('(function(){ let = ; })'); } catch (e) { evalSyntax = e.name + ': ' + e.message; }
      const hostSyntax = __hostCompile('let = ;');
      return { evalStack, hostStack, sameText: evalText === hostText, evalSyntax, hostSyntax };
    })()`,
    { copy: true },
  );
  iso.dispose();
  return r;
}

const result = {
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  n,
  sets: {},
};
for (const [name, list] of Object.entries(sets)) {
  const bytes = list.reduce((a, f) => a + statSync(f).size, 0);
  await trial(list, 'host'); // produces the caches
  const a = [];
  const b = [];
  let rejected = 0;
  for (let i = 0; i < n; i++) {
    a.push((await trial(list, 'inIsolate')).ms);
    const h = await trial(list, 'host');
    b.push(h.ms);
    rejected += h.rejected;
  }
  result.sets[name] = {
    files: list.length,
    kib: Math.round(bytes / 1024),
    todayCheckPlusEvalMs: median(a).toFixed(1),
    hostCompileWithCacheMs: median(b).toFixed(1),
    cacheRejected: rejected,
  };
}
result.observed = await observe();
console.log(JSON.stringify(result, null, 1));
