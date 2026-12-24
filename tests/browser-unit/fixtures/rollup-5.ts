import { readFileSync } from 'node:fs';
import { type BrowserContext, expect } from '@playwright/test';
import type { Lockfile } from '../../../packages/npm-client/src/index.ts';

/**
 * `npm install rollup` as a person types it, no version: the registry's `latest` is a rollup 5
 * (ADR-0188's shim and ADR-0614's twin both reach it). Answers come from the gate lock's entries;
 * its tarballs from the lane. The native packages are named and published for their platforms, as
 * in the registry, and have no bytes here.
 */
const lock = JSON.parse(
  readFileSync(
    new URL('../../registry-locks/bu-rollup-5/package-lock.json', import.meta.url),
    'utf8',
  ),
) as Lockfile;

function packument(name: string): object | undefined {
  const entry = lock.packages[`node_modules/${name}`];
  if (entry !== undefined) return answer(name, { ...entry });
  for (const { optionalDependencies } of Object.values(lock.packages)) {
    const version = optionalDependencies?.[name];
    // `@rollup/rollup-linux-x64-gnu`, `@napi-rs/lzma-linux-x64-gnu`
    const [, os, cpu] = /-([a-z0-9]+)-([a-z0-9]+)(?:-\w+)?$/.exec(name) ?? [];
    if (version !== undefined && os && cpu) {
      const resolved = `${new URL(lock.packages['node_modules/rollup']!.resolved!).origin}/${name}/-/${name.split('/')[1]}-${version}.tgz`;
      return answer(name, { version, resolved, os: [os], cpu: [cpu] });
    }
  }
  return undefined;
}

function answer(
  name: string,
  {
    resolved,
    integrity,
    ...manifest
  }: { version: string; resolved?: string; integrity?: string; [key: string]: unknown },
) {
  return {
    name,
    'dist-tags': { latest: manifest.version },
    versions: {
      [manifest.version]: { name, ...manifest, dist: { tarball: resolved, integrity } },
    },
  };
}

export async function serveRollup5(context: BrowserContext): Promise<void> {
  await context.route('**/npm-registry/**', async (route) => {
    const path = decodeURIComponent(
      new URL(route.request().url()).pathname.slice('/npm-registry/'.length),
    );
    const [name, file] = path.split('/-/');
    if (file !== undefined && lock.packages[`node_modules/${name}`] !== undefined) {
      return route.fallback();
    }
    const body = file === undefined ? packument(name!) : undefined;
    await route.fulfill(body === undefined ? { status: 404 } : { json: body });
  });
}

export const files = {
  'package.json': '{"name":"app","private":true,"type":"module"}\n',
  'src/main.js': `import ms from 'ms';
import { lazy, used } from './lib.js';

console.log(used(ms('2 days')));
lazy().then((m) => console.log(m.default));
`,
  'src/lib.js': `export const used = (x) => \`answer \${x * 2}\`;
export const unused = 'dropped';
export const lazy = () => import('./lazy.js');
`,
  'src/lazy.js': "export default 'late';\n",
  'rollup.config.js': `import commonjs from '@rollup/plugin-commonjs';
import resolve from '@rollup/plugin-node-resolve';

export default {
  input: 'src/main.js',
  output: { dir: 'dist', format: 'es', entryFileNames: '[name]-[hash].js', sourcemap: true },
  plugins: [resolve(), commonjs()],
};
`,
  'build.js': `import { createHash } from 'node:crypto';
import commonjs from '@rollup/plugin-commonjs';
import resolve from '@rollup/plugin-node-resolve';
import { VERSION, rollup } from 'rollup';
import { parseAndWalk, parseAst, parseAstAsync } from 'rollup/parseAst';

// A plugin of one's own over rollup 5's new binding.
const imports = [];
const walker = {
  name: 'walker',
  transform(code) {
    return this.parseAndWalk(code, {
      ImportExpression: (node) => imports.push(node.source.value),
    }).then(() => null);
  },
};
const bundle = await rollup({ input: 'src/main.js', plugins: [walker, resolve(), commonjs()] });
for (const format of ['es', 'cjs', 'system']) {
  const { output } = await bundle.generate({ format, sourcemap: true, dir: 'x' });
  for (const { fileName, code, map } of output)
    if (code) console.log(format, fileName, createHash('sha256').update(code + map).digest('hex'));
}
await bundle.close();
console.log(imports.join());
const jsx = await parseAstAsync('<a>{1}</a>', { jsx: true });
console.log(\`\${VERSION} \${parseAst('a?.b').body[0].expression.type} \${jsx.body[0].expression.type}\`);
const seen = [];
await parseAndWalk('import("x"); let y = 1n;', {
  ImportExpression: (node) => seen.push(node.type),
  Literal: (node) => seen.push(node.bigint ?? node.value),
});
console.log(seen.join());
try {
  parseAst('export const a = ;');
} catch (error) {
  console.log(\`\${error.code} \${error.pos} \${error.message}\`);
}
`,
  'aliased/package.json': '{"private":true,"dependencies":{"r":"npm:rollup@^5"}}\n',
  'aliased/use.js':
    "console.log(require('r').VERSION, require('r/parseAst').parseAst('a?.b').body[0].expression.type);\n",
};

const installs = [
  'npm install rollup',
  'npm install -D @rollup/plugin-node-resolve @rollup/plugin-commonjs ms',
];

/** Terminal output of Node v24.16.0 over npm 11.21.3's install of the same versions, native rollup (2026-12-23). */
const built = `es main.js 727feb7a725030e8129305b558229fdbe61c955d7033f27183d94d554a4eb4bb
es lazy-H9nkPbSH.js ea8b9761fc3f165452b51ea7703bf74d44329b4276691630bdd7d9e8587db360
cjs main.js 76f932f27b6b52906e6b6cf386492716f094b40148248a5cf40d0f521e365bbd
cjs lazy-CmXOJq_p.js b7c7b252fd132d22554a6fb39b43f5d872211216791526e32608fad3d7eea6c8
system main.js e78338f815d5e1344593ec4349de61f46255328b6ae52b3813de97f22459063f
system lazy-CkDVdUFC.js 04824130e0ad38a974f71bedf2dfe4ea5b023079c1c752b9f41f5d91b3c34cea
./lazy.js
5.2.1 ChainExpression JSXElement
ImportExpression,x,1
PARSE_ERROR 17 Expression expected
`;
const emitted = `04019cbe92e1dbd7b01ef6117f3214f7df740c41e17f05162a4ceb166d96a6a9 lazy-H9nkPbSH.js
44e0be0a4355811b9001e6972c5372338694b4c6634635ba4a24fa31661793f3 lazy-H9nkPbSH.js.map
3c2aca4888cd50cb819fdd0725673de1b4b7327a8a690009dbfd8200f895b7af main-6OiMBpoq.js
ddbe897999d45e266d8d9ba4f667818635fb33134aeecc20d57ec3ce26c89478 main-6OiMBpoq.js.map
`;
const hashes = `node -e 'const fs=require("fs");for(const f of fs.readdirSync("dist").sort())console.log(require("crypto").createHash("sha256").update(fs.readFileSync("dist/"+f)).digest("hex")+" "+f)'`;

/** `run` rejects on a failed line. */
export async function rollup5Table(run: (line: string) => Promise<string>) {
  for (const line of installs) await run(line);
  expect(JSON.parse(await run('cat package.json'))).toEqual({
    name: 'app',
    private: true,
    type: 'module',
    dependencies: { rollup: '^5.2.1' },
    devDependencies: {
      '@rollup/plugin-commonjs': '^29.1.2',
      '@rollup/plugin-node-resolve': '^16.1.0',
      ms: '^2.1.3',
    },
  });
  expect(await run('node build.js')).toBe(built);
  await run('node node_modules/.bin/rollup -c');
  expect(await run(hashes)).toBe(emitted);
  expect(await run('node dist/main-6OiMBpoq.js')).toBe('answer 345600000\nlate\n');
  // One line: a terminal keeps `cd`, a sandbox `exec` starts over.
  expect(await run('cd aliased && npm install && node use.js')).toMatch(
    /5\.2\.1 ChainExpression\n$/,
  );
}
