import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, version as esbuildVersion, transform } from 'esbuild';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = dirname(require.resolve('undici/package.json'));
const version = require('undici/package.json').version;
const mode = process.argv[2];
if (!['--write', '--check'].includes(mode) || process.argv.length !== 3) {
  throw new Error('Usage: generate-fetch-classes.mjs --write|--check');
}
if (version !== '7.25.0' || esbuildVersion !== '0.28.0') {
  throw new Error('Fetch source/tool version drift: re-probe ADR-0541');
}
const sources = new Map();
function replace(source, before, after, path) {
  if (source.split(before).length !== 2)
    throw new Error(`Fetch port anchor drift: ${path}: ${before}`);
  return source.replace(before, after);
}
// The class graph loads with the realm, the fetch algorithm with its first use: a module both need
// is the class graph's, handed over by `shared`.
const algorithm = `module.exports = {
  dispatchFetch: require('./lib/web/fetch/index').dispatchFetch,
  DispatchRequest: require('./lib/core/request'),
  DispatcherBase: require('./lib/dispatcher/dispatcher-base'),
  symbols: require('./lib/core/symbols'),
  errors: require('./lib/core/errors')
};`;
const classGraph = (shared) => `module.exports = {
  ...require('./lib/web/fetch/response'),
  ...require('./lib/web/fetch/request'),
  ...require('./lib/web/fetch/headers'),
  ...require('./lib/web/fetch/formdata'),
  fullyReadBody: require('./lib/web/fetch/util').fullyReadBody,
  argumentLengthCheck: require('./lib/web/webidl').webidl.argumentLengthCheck,
  shared: {
${[...shared].map((name) => `    get ${JSON.stringify(name)}() { return require('./${name}') }`).join(',\n')}
  }
};`;
await bundle(classGraph([]));
const classModules = new Set(sources.keys());
const shared = new Set();
const algorithmCode = await bundle(algorithm, classModules, shared);
const classCode = await bundle(classGraph([...shared].sort()));

/** `outside`: modules left to the class graph; the ones the bundle asks for go to `asked`. */
async function bundle(contents, outside, asked) {
  const result = await build({
    stdin: { contents, resolveDir: root },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    target: 'es2022',
    keepNames: true,
    // Node's own bundle: the `user-agent` fetch sends is `node`.
    define: { __UNDICI_IS_NODE__: 'true' },
    plugins: [
      {
        name: 'node-fetch-platform-bindings',
        setup(plugin) {
          if (outside)
            plugin.onResolve({ filter: /^\./ }, ({ path, resolveDir }) => {
              const name = relative(root, require.resolve(join(resolveDir, path))).replaceAll(
                '\\',
                '/',
              );
              if (!outside.has(name)) return;
              asked.add(name);
              return { path: `undici/${name}`, external: true };
            });
          plugin.onLoad({ filter: /\.js$/ }, async ({ path }) => {
            const name = relative(root, path).replaceAll('\\', '/');
            let source = await readFile(path, 'utf8');
            sources.set(name, createHash('sha256').update(source).digest('hex'));
            const edit = (before, after) => {
              source = replace(source, before, after, name);
            };
            if (name === 'lib/core/util.js') {
              // These socket helpers are outside the class graph's executed path.
              // Resolve their real builtin only if called; class installation needs no net registration.
              edit("const { IncomingMessage } = require('node:http')", '');
              edit("const net = require('node:net')", '');
              edit('net.isIP(servername)', "require('node:net').isIP(servername)");
              edit('=== IncomingMessage', "=== require('node:http').IncomingMessage");
            }
            if (name === 'lib/web/webidl/index.js') {
              edit('types.isProxy(O)', '__riftyFetchPlatform.isProxy(O)');
              edit('value.isWellFormed()', '__riftyFetchPlatform.isUSVString(value)');
              edit('value.toWellFormed()', '__riftyFetchPlatform.toUSVString(value)');
              edit('`${value}`.toWellFormed()', '__riftyFetchPlatform.toUSVString(`${value}`)');
            }
            if (name === 'lib/web/fetch/headers.js') {
              edit('util.types.isProxy(V)', '__riftyFetchPlatform.isProxy(V)');
            }
            if (name === 'lib/web/fetch/index.js') {
              // rifty's fetch (`network.ts`) made the Request and picks the transport: no Agent, no
              // sockets, no global dispatcher.
              edit("const { getGlobalDispatcher } = require('../../global')", '');
              edit('dispatcher = getGlobalDispatcher(), // undici', 'dispatcher,');
              edit(
                "function fetch (input, init = undefined) {\n  webidl.argumentLengthCheck(arguments, 1, 'globalThis.fetch')",
                'function dispatchFetch (requestObject, dispatcher) {',
              );
              edit(
                `  let requestObject

  try {
    requestObject = new Request(input, init)
  } catch (e) {
    p.reject(e)
    return p.promise
  }
`,
                '',
              );
              edit('dispatcher: getRequestDispatcher(requestObject), // undici', 'dispatcher,');
              edit('module.exports = {\n  fetch,', 'module.exports = {\n  dispatchFetch,');
              // Only an upgrade reads it: `node:http` is net's, absent from a realm without it.
              edit(
                "const { STATUS_CODES } = require('node:http')",
                "const STATUS_CODES = { get 101() { return require('node:http').STATUS_CODES[101] } }",
              );
              // The guest's own timeline, whatever the realm's global `performance` is.
              edit(
                'const markResourceTiming = performance.markResourceTiming',
                "const { markResourceTiming } = require('node:perf_hooks').performance",
              );
            }
            if (name === 'lib/web/fetch/request.js') {
              edit('process.emitWarning(', '__riftyFetchPlatform.emitWarning(');
            }
            return { contents: source, loader: 'js' };
          });
        },
      },
    ],
  });
  return result.outputFiles[0].text;
}
const provenance = [...sources].sort(([a], [b]) => a.localeCompare(b));
const sha = createHash('sha256').update(JSON.stringify(provenance)).digest('hex');
const factory = async (name, code) => {
  const compiled = await transform(
    `export default function ${name}(require, process, Buffer, __riftyFetchPlatform) {
const module = {exports:{}};
${code}
return module.exports;
}`,
    { format: 'esm', target: 'es2022', minify: true, keepNames: true, legalComments: 'eof' },
  );
  return `// Generated by tools/publishing/generate-fetch-classes.mjs; do not edit.\n// undici ${version}, source graph sha256 ${sha}; esbuild ${esbuildVersion}. ADR-0541.\n${compiled.code}`;
};
const output = await factory('createFetchClasses', classCode);
const directory = fileURLToPath(
  new URL('../../packages/runtime-js/src/builtins/fetch/generated/', import.meta.url),
);
const files = {
  'classes.js': output,
  'algorithm.js': await factory('createFetchAlgorithm', algorithmCode),
  'undici.LICENSE': await readFile(join(root, 'LICENSE'), 'utf8'),
  'sources.json': `${JSON.stringify({ version, esbuild: esbuildVersion, sha256: sha, sources: Object.fromEntries(provenance) }, null, 2)}\n`,
};
for (const [name, bytes] of Object.entries(files)) {
  if (mode === '--write') {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, name), bytes);
  } else if ((await readFile(join(directory, name), 'utf8')) !== bytes) {
    throw new Error(`Fetch classes drift: ${name}; run pnpm fetch-classes:generate`);
  }
}
console.log(`fetch-classes ${mode}: undici ${version}, ${Buffer.byteLength(output)} bytes, ${sha}`);

// Function#toString depends on the host transpiler (tsx injects __name).
// Compile the same closed bootstrap ahead of time, including its helpers.
const proxySourceUrl = new URL('../../packages/io/src/util/proxy-identity.ts', import.meta.url);
const proxySource = await readFile(proxySourceUrl, 'utf8');
const ast = ts.createSourceFile('proxy-identity.ts', proxySource, ts.ScriptTarget.Latest, true);
const declaration = ast.statements.find(
  (statement) =>
    ts.isFunctionDeclaration(statement) && statement.name?.text === 'createProxyIdentity',
);
if (declaration === undefined) throw new Error('Missing Proxy identity bootstrap');
const functionSource = declaration.getText(ast).replace(/^export\s+/u, '');
const bootstrap = await transform(`(${functionSource})().isProxy`, {
  loader: 'ts',
  target: 'es2022',
  minify: true,
  keepNames: false,
});
const expression = ts.createSourceFile(
  'bootstrap.js',
  bootstrap.code,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.JS,
);
if (expression.statements.length !== 1 || !ts.isExpressionStatement(expression.statements[0]))
  throw new Error('Proxy bootstrap is not a closed expression');
const proxyHash = createHash('sha256').update(proxySource).digest('hex');
const proxyOutput = `// Generated by tools/publishing/generate-fetch-classes.mjs; source sha256 ${proxyHash}.\nexport default ${JSON.stringify(bootstrap.code)};\n`;
const proxyOutputUrl = new URL(
  '../../packages/runtime-js/src/internal/generated/proxy-identity.js',
  import.meta.url,
);
if (mode === '--write') {
  await mkdir(dirname(fileURLToPath(proxyOutputUrl)), { recursive: true });
  await writeFile(proxyOutputUrl, proxyOutput);
} else if ((await readFile(proxyOutputUrl, 'utf8')) !== proxyOutput)
  throw new Error('Proxy bootstrap drift: run pnpm fetch-classes:generate');
