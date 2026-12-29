import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, version as esbuildVersion, transform } from 'esbuild';
import ts from 'typescript';
import { LINK } from './third-party-notices.mjs';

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
// Node's `WebSocket`: a file the first loopback address reads (ADR-0640). `host`: `fetch/install.ts`.
const glue = fileURLToPath(
  new URL('../../packages/runtime-js/src/builtins/fetch/web-socket.ts', import.meta.url),
);
const webSocket = `const { WebSocket } = require('./lib/web/websocket/websocket');
module.exports = WebSocket;`;
const overHost = {
  'rifty:glue': `export * from ${JSON.stringify(glue)}`,
  'rifty:transport': `module.exports = require('rifty:glue').webSocketTransport(host, {
    fetching: require('./lib/web/fetch/index').fetching,
    DispatchRequest: require('./lib/core/request'),
    errors: require('./lib/core/errors')
  })`,
  // The browser's classes, which are the program's globals; Node has no global `ErrorEvent`.
  'rifty:events': `module.exports = {
    ErrorEvent: require('./lib/web/websocket/events').ErrorEvent,
    CloseEvent: host.CloseEvent,
    createFastMessageEvent: (type, init) => new host.MessageEvent(type, init)
  }`,
};
await bundle(classGraph([]));
const classModules = new Set(sources.keys());
const shared = new Set();
const algorithmCode = await bundle(algorithm, classModules, shared);
const webSocketCode = await bundle(webSocket, classModules, shared);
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
          plugin.onResolve({ filter: /^rifty:/ }, ({ path }) => ({ path, namespace: 'rifty' }));
          plugin.onLoad({ filter: /.*/, namespace: 'rifty' }, ({ path }) => ({
            contents: overHost[path],
            resolveDir: root,
          }));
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
            if (name === 'lib/web/websocket/events.js') {
              // `ErrorEvent` alone: Node has no global one.
              const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
              source = [
                "const { webidl } = require('../webidl');\nconst { kEnumerableProperty } = require('../../core/util');\n",
                part('class ErrorEvent', 'Object.defineProperties(MessageEvent.prototype'),
                part(
                  'Object.defineProperties(ErrorEvent.prototype',
                  'webidl.converters.MessagePort =',
                ),
                part('const eventInit = [', 'webidl.converters.MessageEventInit ='),
                part('webidl.converters.ErrorEventInit =', 'module.exports ='),
                'module.exports = { ErrorEvent };',
              ].join('');
            }
            if (name === 'lib/web/websocket/connection.js') {
              edit(
                "const { fetching } = require('../fetch/index')",
                "const { fetching } = require('rifty:transport')",
              );
            }
            if (name === 'lib/web/websocket/websocket.js') {
              edit(
                "const { getGlobalDispatcher } = require('../../global')",
                "const { getGlobalDispatcher, failure } = require('rifty:transport')",
              );
              edit('error: new TypeError(reason)', 'error: failure(reason)');
              edit("require('./events')", "require('rifty:events')");
              // Asked by `host-async-keepalive.ts`: the objects have the browser's prototype.
              source = source.replaceAll('webidl.brandCheck(this, WebSocket)\n', '\n');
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
const HEAD = `// Generated by tools/publishing/generate-fetch-classes.mjs; do not edit.\n// undici ${version}, source graph sha256 ${sha}; esbuild ${esbuildVersion}. ADR-0541.\n`;
const factory = async (name, code) => {
  const compiled = await transform(
    `export default function ${name}(require, process, Buffer, __riftyFetchPlatform) {
const module = {exports:{}};
${code}
return module.exports;
}`,
    { format: 'esm', target: 'es2022', minify: true, keepNames: true, legalComments: 'eof' },
  );
  return `${HEAD}${compiled.code}`;
};
const output = await factory('createFetchClasses', classCode);
const directory = fileURLToPath(
  new URL('../../packages/runtime-js/src/builtins/fetch/generated/', import.meta.url),
);
const webSocketFile = async () => {
  const { code } = await transform(
    `'use strict';
const { bindings, DOMException } = host;
const EventTarget = Object.getPrototypeOf(host.native);
const require = bindings[0], process = bindings[1], Buffer = bindings[2], __riftyFetchPlatform = bindings[3];
const { Blob } = require('node:buffer');
{
${webSocketCode}
}`,
    { target: 'es2022', minify: true, keepNames: true, legalComments: 'none' },
  );
  return `${HEAD}// MIT, undici.LICENSE.\n${LINK}\n${code}//# sourceURL=node:internal/deps/undici/undici\n`;
};
const files = {
  'classes.js': output,
  'algorithm.js': await factory('createFetchAlgorithm', algorithmCode),
  'node-websocket.js': await webSocketFile(),
  'asset-url.ts': `// Generated by tools/publishing/generate-fetch-classes.mjs; do not edit. ADR-0640.
/** The file beside this module, or beside the bundle's file that holds it; Vite and webpack emit it. */
export const nodeWebSocketUrl = (): string => new URL('./node-websocket.js', import.meta.url).href;
`,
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
