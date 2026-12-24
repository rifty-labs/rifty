// The guest bundle (`dist/guest.js`) with timing marks: text patches, each asserted to match
// exactly once (a moved site fails loudly, never measures silently wrong). Exclusive time per
// category, a stack: entering a category stops the clock of the one below it. Clock: the
// isolate's own `Date.now()` (~60 ns, no crossing). A sync host callback was tried first: under
// load each crossing waits for the worker's main thread to wake (README §Clock). Whole ms: a
// span's measured length is unbiased (its start's phase in the ms is uniform), so totals over
// many spans and runs are; one short span is not. `level` 'full' also wraps every method of the
// run's layered FS.

/** Categories a `require` from guest code splits into (README §Method). */
export const REQUIRE_CATEGORIES = [
  'resolve', // resolver.resolvePath (the FS calls it makes are `fs` in full mode)
  'readResolved', // resolver.readResolved beyond readResolvedModule (its cache, scope lookups)
  'read', // readResolvedModule: the file's read, UTF-8 decode, scope, kind (detect apart)
  'detect', // detectJavaScriptKind: syntax detection of a type-less `.js` (a V8 compile)
  'helperNames', // cjsHelperNames: a scan of the source for free helper names
  'acornImport', // rewriteDynamicImports: acorn parse + walk when the text holds `import`
  'acornFn', // the Function/eval routing walk, its acorn parse included (rewriteCjsFunctionConstructorReferences, functionConstructorEdits; since ADR-0641 the one routing pass: rewriteCjsSource, cjsRoutingEdits)
  'v8check', // compileCjsFactory's first `new Function(params, source)`: a syntax check
  'v8compile', // compileCjsFactory's indirect eval of the wrapper (the factory in use) + rest
  'exec', // the module's top-level code (its own time: nested requires are their own)
  'builtin', // a rifty builtin's first load (require('zlib'), 'stream', ...)
  'loader', // executeCjs / compileCjsSource / require's own time outside the above
  'record', // a packed analysis read back (template pack v3: analysisOf)
  'fs', // full mode: the layered FS's own methods (count and bytes too)
];
/** Roots that are no require: '-' the program entry and its main module, '@x' a phase. */
export const isRequireRoot = (root) => root !== '-' && !root.startsWith('@');

const PRELUDE = `
const __rp = (() => {
  const now = Date.now;
  const level = globalThis.__riftyProbeLevel;
  delete globalThis.__riftyProbeLevel;
  const stringify = JSON.stringify;
  const apply = Reflect.apply;
  const stack = [];
  const acc = Object.create(null);
  let last = 0;
  let depth = 0;
  let root = '-';
  const add = (key, dt) => {
    const a = acc[key] || (acc[key] = [0, 0, 0]);
    a[0] += dt;
  };
  const enter = (cat) => {
    const t = now();
    if (stack.length > 0) add(stack[stack.length - 1], t - last);
    const key = root + '|' + cat;
    stack.push(key);
    const a = acc[key] || (acc[key] = [0, 0, 0]);
    a[1]++;
    last = t;
    return key;
  };
  const leave = () => {
    const t = now();
    add(stack.pop(), t - last);
    last = t;
  };
  const lateRequire = () => !stack.some((key) => key === '-|exec');
  const span = (cat, fn, self, args) => {
    enter(cat);
    try {
      return apply(fn, self, args);
    } finally {
      leave();
    }
  };
  return {
    level,
    span,
    enter,
    leave,
    /** A require from guest code: the outermost one names the root its subtree is charged to. */
    req(specifier, fn) {
      const outer = depth === 0;
      const before = root;
      // After the main module returned (a lazy require at run time): 'late:'.
      if (outer) root = (lateRequire() ? 'late:' : '') + specifier;
      depth++;
      try {
        return span('loader', fn, undefined, []);
      } finally {
        depth--;
        if (outer) root = before;
      }
    },
    /** A phase outside require (restore, capture): its own root. */
    phase(name, fn, self, args) {
      const before = root;
      root = '@' + name;
      try {
        return span(name, fn, self, args);
      } finally {
        root = before;
      }
    },
    bytes(n) {
      const a = acc[stack[stack.length - 1]];
      if (a) a[2] += n;
    },
    /** Full mode: every method of the run's FS, timed as 'fs' and counted by name. */
    wrapFs(fs) {
      if (level !== 'full') return;
      const seen = new Set();
      for (let p = Object.getPrototypeOf(fs); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
        for (const name of Object.getOwnPropertyNames(p)) {
          if (name === 'constructor' || seen.has(name)) continue;
          seen.add(name);
          const d = Object.getOwnPropertyDescriptor(p, name);
          if (typeof d.value !== 'function') continue;
          const orig = d.value;
          const cat = 'fs';
          const counter = 'fs.' + name;
          Object.defineProperty(fs, name, {
            configurable: true,
            writable: true,
            value: function (...a) {
              const key = root + '|' + counter;
              const c = acc[key] || (acc[key] = [0, 0, 0]);
              c[1]++;
              enter(cat);
              try {
                const r = apply(orig, this, a);
                if (r && typeof r.byteLength === 'number') c[2] += r.byteLength;
                else if (r && r.bytes && typeof r.bytes.byteLength === 'number') c[2] += r.bytes.byteLength;
                return r;
              } finally {
                leave();
              }
            },
          });
        }
      }
    },
    dump() {
      return stringify({ acc, open: stack.length });
    },
  };
})();
`;

/** The syntax check inline (base): Node's compileFunction contract (the source alone a function body). */
const CHECK_SITE = [
  'new Function(...NODE_PARAMS, `${source}${sourceURL}`);',
  '__rp.enter("v8check"); try { new Function(...NODE_PARAMS, `${source}${sourceURL}`); } finally { __rp.leave(); }',
];
// Main since ADR-0641: the realm's own Function.
const CHECK_SITE_HOST = [
  'new HostFunction(...NODE_PARAMS, `${source}${sourceURL}`);',
  '__rp.enter("v8check"); try { new HostFunction(...NODE_PARAMS, `${source}${sourceURL}`); } finally { __rp.leave(); }',
];
/** `[find, replace]`: `find` must occur exactly once; a list of them: exactly one of them must. */
const SITES = [
  // The module's top-level code.
  [
    `    return fn.call(
      moduleObject.exports,
      moduleObject.exports,
      require2,
      moduleObject,
      filename,
      dirname(filename)
    );`,
    `    return __rp.span("exec", fn, moduleObject.exports, [
      moduleObject.exports,
      require2,
      moduleObject,
      filename,
      dirname(filename)
    ]);`,
  ],
  // A guest require: resolve, builtin, read (esbuild names the `from` binding per bundle).
  ['from2', 'from3'].map((from) => [
    `      const req = ((specifier) => {
        const target = resolver.resolvePath(specifier, { fromFile: ${from}, esm: false });
        if (target.kind === "builtin") return loadBuiltinForLoader(target.id);
        if (target.canonical && pendingMain?.id !== target.path) {
          const cached3 = tryLoadCachedCjs(target.path, registry, cjsCache, parent2);
          if (cached3 !== CJS_CACHE_MISS) return cached3;
        }
        return deps.loadSync(resolver.readResolved(target.path), parent2);
      });`,
    `      const req = ((specifier) => __rp.req(specifier, () => {
        const target = __rp.span("resolve", resolver.resolvePath, resolver, [specifier, { fromFile: ${from}, esm: false }]);
        if (target.kind === "builtin") return __rp.span("builtin", loadBuiltinForLoader, void 0, [target.id]);
        if (target.canonical && pendingMain?.id !== target.path) {
          const cached3 = tryLoadCachedCjs(target.path, registry, cjsCache, parent2);
          if (cached3 !== CJS_CACHE_MISS) return cached3;
        }
        return deps.loadSync(__rp.span("readResolved", resolver.readResolved, resolver, [target.path]), parent2);
      }));`,
  ]),
  // Bytes of each module file read.
  [
    'const { bytes, path: filePath2 } = vfs.readFileReal(resolvedPath);',
    'const { bytes, path: filePath2 } = vfs.readFileReal(resolvedPath); __rp.bytes(bytes.byteLength);',
  ],
  // restoreLayered: the pack's index and the state's decode apart; the FS wrapped (full mode).
  [
    [
      `    const fs2 = decodeLayeredState(
      { LayeredFsSync, MemoryFsSync },
      templateIndex(new Uint8Array(pack)),
      bytes,
      options
    );`,
      `    const __index = __rp.span("index", templateIndex, void 0, [new Uint8Array(pack)]);
    const fs2 = __rp.span("decode", decodeLayeredState, void 0, [
      { LayeredFsSync, MemoryFsSync },
      __index,
      bytes,
      options
    ]);
    __rp.wrapFs(fs2);`,
    ],
    // esbuild names the `options` binding per bundle.
    ...['options', 'options2'].map((options) => [
      `    const index = templateIndex(new Uint8Array(pack));
    const fs2 = decodeLayeredState({ LayeredFsSync, MemoryFsSync }, index, bytes, ${options});`,
      `    const index = __rp.span("index", templateIndex, void 0, [new Uint8Array(pack)]);
    const fs2 = __rp.span("decode", decodeLayeredState, void 0, [{ LayeredFsSync, MemoryFsSync }, index, bytes, ${options}]);
    __rp.wrapFs(fs2);`,
    ]),
  ],
];

/** Whole functions: `function NAME(` declared once; the body moves to NAME__o. */
const WRAPPED = {
  readResolvedModule: 'read',
  detectJavaScriptKind: 'detect',
  cjsHelperNames: 'helperNames',
  compileCjsFactory: 'v8compile',
  compileCjsSource: 'loader',
  executeCjs: 'loader',
  // The program entry's synchronous part (its main module's load is charged to root '-').
  runNodeEntry2: 'entry',
};
/** As {@link WRAPPED}, each in the builds that have it (base, or the template analysis' build). */
const WRAPPED_IF_PRESENT = {
  rewriteDynamicImports: 'acornImport',
  // Main since ADR-0641: one routing pass (prefilter, acorn parse, walk), `acornFn` here.
  rewriteCjsSource: 'acornFn',
  cjsRoutingEdits: 'acornFn',
  rewriteCjsFunctionConstructorReferences: 'acornFn',
  functionConstructorEdits: 'acornFn',
  analysisOf: 'record',
  // The syntax check as its own function (the template analysis' build).
  assertCjsFunctionBody: 'v8check',
};
/** Phases outside require, each its own root: restore, the runtime's per-run install, capture. */
const PHASES = { restoreLayered: 'restoreLayered', setUp: 'setUp', snapshot: 'snapshot' };

const once = (text, find) => {
  const at = text.indexOf(find);
  if (at === -1) throw new Error(`instrument: site not found: ${find.slice(0, 80)}`);
  if (text.indexOf(find, at + 1) !== -1)
    throw new Error(`instrument: site not unique: ${find.slice(0, 80)}`);
  return at;
};

export function instrumentGuest(source) {
  const head = '"use strict";\n';
  if (!source.startsWith(head))
    throw new Error('instrument: bundle does not start with "use strict"');
  let text = head + PRELUDE + source.slice(head.length);
  const check = [CHECK_SITE, CHECK_SITE_HOST].filter(([find]) => text.includes(find));
  const sites = [...check, ...SITES];
  for (const site of sites) {
    const alternatives = Array.isArray(site[0]) ? site : [site];
    const found = alternatives.filter(([find]) => text.includes(find));
    if (found.length !== 1)
      throw new Error(`instrument: ${found.length} of a site's alternatives found`);
    const [find, replace] = found[0];
    const at = once(text, find);
    text = text.slice(0, at) + replace + text.slice(at + find.length);
  }
  const wrap = (name, body) => {
    const find = `  function ${name}(`;
    const at = once(text, find);
    text = `${text.slice(0, at)}  function ${name}(...__a) { ${body} }\n  function ${name}__o(${text.slice(at + find.length)}`;
  };
  for (const [name, cat] of Object.entries(WRAPPED))
    wrap(name, `return __rp.span(${JSON.stringify(cat)}, ${name}__o, this, __a);`);
  const present = Object.entries(WRAPPED_IF_PRESENT).filter(([name]) =>
    text.includes(`  function ${name}(`),
  );
  if (present.length < 1) throw new Error('instrument: no routing walk found');
  for (const [name, cat] of present)
    wrap(name, `return __rp.span(${JSON.stringify(cat)}, ${name}__o, this, __a);`);
  for (const [name, cat] of Object.entries(PHASES))
    wrap(name, `return __rp.phase(${JSON.stringify(cat)}, ${name}__o, this, __a);`);
  return text;
}
