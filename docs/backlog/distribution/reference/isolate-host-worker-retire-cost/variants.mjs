// Throwaway builds of the package: `node variants.mjs <built packages/isolate-host> <out dir> <minfo.node>`.
// Each `<out>/<name>/` = a copy of `dist/` with text patches (each asserted to match exactly once) +
// `node_modules` / `tests` / `package.json` linked to the package's. Every variant carries the same
// logging patch (`LOG`): what the worker judged, when, and glibc's accounting; `main` carries only it.
// Nothing here is product: the patches exist to price options, on disk only in `<out>`.
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const [pkg, out, addon] = process.argv.slice(2);
const MiB = 1024 * 1024;

const once = (text, from, to, what) => {
  const n = text.split(from).length - 1;
  if (n !== 1) throw new Error(`${what}: ${n} matches of ${JSON.stringify(from.slice(0, 60))}`);
  return text.replace(from, to);
};

// The worker's log: one JSON line per event to dist/plog/<pid>.jsonl; clock = epoch ms (timeOrigin + now).
const LOG = (src) => {
  let c = src;
  c = once(
    c,
    'import { readFileSync } from "node:fs";',
    `import { readFileSync, openSync as __pOpen, writeSync as __pWrite, mkdirSync as __pMk } from "node:fs";
import { createRequire as __pReq } from "node:module";
import { getHeapStatistics as __pHeap } from "node:v8";
__pMk(new URL("./plog/", import.meta.url), { recursive: true });
const __plog = __pOpen(new URL(\`./plog/\${process.pid}.jsonl\`, import.meta.url), "a");
const __pt = () => performance.timeOrigin + performance.now();
const __p = (o) => __pWrite(__plog, JSON.stringify({ t: __pt(), ...o }) + "\\n");
const __minfo = __pReq(import.meta.url)("./minfo.node");
const __mi = () => { const m = __minfo.info(); const h = __pHeap(); return { ...m, v8phys: h.total_physical_size, v8malloc: h.malloced_memory, v8ext: h.external_memory }; };
let __lastRun = 0;
__p({ e: "start" });`,
    'log import',
  );
  // A request read: its call id.
  c = once(
    c,
    'async function run(request, stateBytes) {',
    'async function run(request, stateBytes) {\n  __lastRun = __pt(); __p({ e: "run", call: request.call, live: live.size, held: heldBytes });',
    'log run',
  );
  // The judgement after a run's isolate ended: the read, then 1 ms reads for 150 ms (or until the next request): the free's time course.
  c = once(
    c,
    '      const unsettled = !retiring && !settling && rss - pendingBytes() > RECYCLE_RSS_BYTES;',
    `      const unsettled = !retiring && !settling && rss - pendingBytes() > RECYCLE_RSS_BYTES;
      if (state.unwound && idle) {
        const __t0 = __pt(); const __at = __lastRun; const __c = [];
        const __tick = () => { const dt = __pt() - __t0; __c.push([Math.round(dt * 10) / 10, Math.round(ownRss() / 1048576 * 10) / 10]);
          if (dt < 150 && __lastRun === __at) setTimeout(__tick, 1); else __p({ e: "course", call: id, c: __c, mi: __mi() }); };
        __p({ e: "judge", call: id, own: rss, pend: pendingBytes(), held: heldBytes, unsettled, retiring, settling, mi: __mi() });
        setTimeout(__tick, 1);
      }`,
    'log judge',
  );
  c = once(
    c,
    '    settling = false;\n    stdin.resume();\n    if (rss > RECYCLE_RSS_BYTES) retire();',
    '    settling = false;\n    __p({ e: "settled", waited: performance.now() - end + RELEASE_WAIT_MS, own: rss, over: rss > RECYCLE_RSS_BYTES });\n    stdin.resume();\n    if (rss > RECYCLE_RSS_BYTES) retire();',
    'log settled',
  );
  c = once(
    c,
    'var retire = () => {\n  if (retiring) return;',
    'var retire = () => {\n  if (retiring) return;\n  __p({ e: "retire", own: ownRss() });',
    'log retire',
  );
  // Idle for 500 ms: once a second, the worker's own reading and glibc's (the time course of what stays).
  c = once(
    c,
    'var retiring = false;',
    `var retiring = false;
setInterval(() => { if (live.size === 0 && __pt() - __lastRun > 500) __p({ e: "idle", own: ownRss(), mi: __mi() }); }, 1000).unref();`,
    'log idle',
  );
  return c;
};

const line = (mib) => (c) =>
  once(
    c,
    'var RECYCLE_RSS_BYTES = 256 * 1024 * 1024;',
    `var RECYCLE_RSS_BYTES = ${mib} * 1024 * 1024;`,
    `line ${mib}`,
  );
const wait = (ms) => (c) =>
  once(c, 'var RELEASE_WAIT_MS = 100;', `var RELEASE_WAIT_MS = ${ms};`, `wait ${ms}`);
// `malloc_trim(0)` right before the judgement's read (the measurement addon: what a native call would give; not reachable from Node).
const trimAtJudge = (c) =>
  once(
    c,
    '      const rss = state.unwound && idle ? ownRss() : 0;',
    '      if (state.unwound && idle) __minfo.trim();\n      const rss = state.unwound && idle ? ownRss() : 0;',
    'trim at judge',
  );
// The consumer: the worker's environment at spawn.
const env = (vars) => (c) =>
  once(c, '      env: {},', `      env: ${JSON.stringify(vars)},`, 'env');
// The consumer: at a `retire` frame, a replacement is started at once (and, `tpl`, sent the template the retiring worker held).
const prespawn = (tpl) => (src) => {
  let c = src;
  c = once(
    c,
    '    if (kind === KIND.retire) {\n      this.retiring = true;\n      this.pool.settleWorker(this);',
    '    if (kind === KIND.retire) {\n      this.retiring = true;\n      this.pool.prespawn(this);\n      this.pool.settleWorker(this);',
    'prespawn hook',
  );
  c = once(
    c,
    '      const template = sandbox?.template;\n      if (template !== void 0 && !this.#templates.has(template.key)) {',
    '      const template = sandbox?.template;\n      if (template !== void 0) this.lastTemplate = template;\n      if (template !== void 0 && !this.#templates.has(template.key)) {',
    'last template',
  );
  c = once(
    c,
    'var Worker = class {\n',
    `var Worker = class {
  pretemplate(template) {
    if (this.#templates.has(template.key)) return;
    this.#templates.add(template.key);
    this.#write(\`\${JSON.stringify({ type: "bytes", bytes: template.pack.byteLength })}\\n\`);
    this.#write(template.pack);
    this.send({ type: "template", key: template.key });
  }
`,
    'pretemplate',
  );
  c = once(
    c,
    '  #spawn(solo) {',
    `  prespawn(from) {
    const free = this.#workers.some((w) => w !== from && !w.solo && !w.retiring && !w.exited && !w.channelEnded && w.ended === void 0 && w.running.size < SHARD);
    if (free) return;
    const w = this.#spawn(false);
    ${tpl ? 'if (from.lastTemplate !== void 0) w.pretemplate(from.lastTemplate);' : ''}
  }
  #spawn(solo) {`,
    'prespawn',
  );
  return c;
};

// A V8 flag set in the worker at start, beside main's own `setFlagsFromString` calls.
const v8flag = (flag) => (c) =>
  once(
    c,
    'setFlagsFromString("--no-minor-gc-task");',
    `setFlagsFromString("--no-minor-gc-task");\nsetFlagsFromString(${JSON.stringify(flag)});`,
    `flag ${flag}`,
  );
const MMAP = { GLIBC_TUNABLES: 'glibc.malloc.mmap_threshold=131072' };

export const VARIANTS = {
  main: {},
  // The big-malloc counter (bigalloc.c) preloaded into every worker; its log beside the worker's (dist/plog/<pid>.txt).
  bigalloc: { bigalloc: true },
  // No logging patch at all: what the instrumentation itself costs in retirements (counted by the driver from retire frames).
  plain: { log: false },
  away: { child: [line(256 * 1024)] },
  L288: { child: [line(288)] },
  L320: { child: [line(320)] },
  L384: { child: [line(384)] },
  W10: { child: [wait(10)] },
  W20: { child: [wait(20)] },
  W50: { child: [wait(50)] },
  pre: { index: [prespawn(false)] },
  pretpl: { index: [prespawn(true)] },
  trimref: { child: [trimAtJudge] },
  mmap128k: { index: [env({ GLIBC_TUNABLES: 'glibc.malloc.mmap_threshold=131072' })] },
  mmap32k: { index: [env({ GLIBC_TUNABLES: 'glibc.malloc.mmap_threshold=32768' })] },
  trim0: { index: [env({ GLIBC_TUNABLES: 'glibc.malloc.trim_threshold=0' })] },
  awaymmap: { child: [line(256 * 1024)], index: [env(MMAP)] },
  awaymmap32k: {
    child: [line(256 * 1024)],
    index: [env({ GLIBC_TUNABLES: 'glibc.malloc.mmap_threshold=32768' })],
  },
  awaytrim0: {
    child: [line(256 * 1024)],
    index: [env({ GLIBC_TUNABLES: 'glibc.malloc.trim_threshold=0' })],
  },
  mr: { child: [v8flag('--gc-memory-reducer-start-delay-ms=100')] },
  awaymr: { child: [line(256 * 1024), v8flag('--gc-memory-reducer-start-delay-ms=100')] },
  mmaptrim: {
    index: [
      env({
        GLIBC_TUNABLES: 'glibc.malloc.mmap_threshold=131072:glibc.malloc.trim_threshold=131072',
      }),
    ],
  },
};

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const names = process.argv[5] ? process.argv[5].split(',') : Object.keys(VARIANTS);
  for (const name of names) {
    const v = VARIANTS[name];
    if (!v) throw new Error(`no variant ${name}`);
    const dir = join(out, name);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    cpSync(join(pkg, 'dist'), join(dir, 'dist'), { recursive: true });
    copyFileSync(addon, join(dir, 'dist/minfo.node'));
    for (const l of ['node_modules', 'tests', 'package.json'])
      symlinkSync(join(pkg, l), join(dir, l));
    const patch = (file, fns) => {
      let c = readFileSync(join(dir, 'dist', file), 'utf8');
      for (const f of fns) c = f(c);
      writeFileSync(join(dir, 'dist', file), c);
    };
    patch('child.js', [...(v.log === false ? [] : [LOG]), ...(v.child ?? [])]);
    if (v.bigalloc) {
      copyFileSync(join(dirname(addon), 'bigalloc.so'), join(dir, 'dist/bigalloc.so'));
      patch('index.js', [
        env({ LD_PRELOAD: join(dir, 'dist/bigalloc.so'), BIGALLOC_DIR: join(dir, 'dist/plog') }),
      ]);
    }
    if (v.index) patch('index.js', v.index);
    console.log(`${name}: ${dir}`);
  }
}
void MiB;
