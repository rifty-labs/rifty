import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import { withRegistry } from './fixtures/npm-express/oracle.ts';
import { setup } from './fixtures/npm-express/scenario.ts';

// Adjacent registry releases, including the bundled napi-wasm in Lightning CSS.
async function archives(origin: string) {
  const registry = 'tests/integration/fixtures/registry';
  const packages = `${registry}/rollup-companions/packages`;
  const bodies = new Map<string, Buffer>();
  const manifests = new Map<string, Record<string, unknown>>();
  for (const file of [
    ...['4.63.1', '4.63.2'].flatMap((v) => [
      `${packages}/rollup-${v}`,
      `${packages}/rollup-wasm-node-${v}`,
    ]),
    ...['1.32.0', '1.33.0'].flatMap((v) => [
      `${registry}/twin-wrappers/lightningcss-${v}`,
      `tools/shadow-registry/src/fixtures/lightningcss-wasm-${v}`,
    ]),
    `${packages}/types-estree-1.0.9`,
    `${registry}/vite-trees/detect-libc-2.1.2`,
  ]) {
    const bytes = readFileSync(`${file}.tgz`);
    const pkg = JSON.parse(
      execFileSync(
        'tar',
        [
          'xOf',
          `${file}.tgz`,
          file.endsWith('estree-1.0.9') ? 'estree/package.json' : 'package/package.json',
        ],
        { encoding: 'utf8' },
      ),
    );
    const { name, version } = pkg;
    const path = `/${name}/-/${name.split('/').pop()}-${version}.tgz`;
    const versions = manifests.get(name) ?? {};
    versions[version] = {
      ...pkg,
      dist: {
        tarball: origin + path,
        integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
      },
    };
    manifests.set(name, versions);
    bodies.set(path, bytes);
  }
  for (const [name, versions] of manifests)
    bodies.set(
      `/${name}`,
      Buffer.from(
        JSON.stringify({ name, versions, 'dist-tags': { latest: Object.keys(versions).at(-1) } }),
      ),
    );
  return bodies;
}

const use = `
import {createRequire} from 'node:module';
import fs from 'node:fs';
const require=createRequire(import.meta.url);
for (const [rollup,css,version] of [['rollup','lightningcss','1.32.0'],['other-rollup','other-css','1.33.0']]){
 const r=await import(rollup);
 const bundle=await r.rollup({input:'x',plugins:[{name:'input',resolveId:()=> 'x',load:()=> 'export const x = 1 + 2;'}]});
 const js=(await bundle.generate({format:'es'})).output[0].code;
 await bundle.close();
 const style=api=>api.transform({filename:'a.css',code:Buffer.from('.a { color: #ff0000; }'),minify:true}).code.toString();
 console.log(JSON.stringify([r.VERSION,js,style(require(css)),style(await import(css))]));
 const file=require.resolve(css);
 if(!file.startsWith('/.rifty/twins/'))throw Error(file);
 const manifest=JSON.parse(fs.readFileSync(require('node:path').join(file,'..','package.json'),'utf8'));
 if(manifest.name!=='lightningcss-wasm'||manifest.version!==version)throw Error(file+' '+manifest.version);
 if(import.meta.resolve(css)!==require('node:url').pathToFileURL(file.replace(/cjs$/, 'mjs')).href)throw Error(css);
 try {fs.writeFileSync(file,'overwritten');throw Error('mutable twin')} catch(e){if(e.code!=='EROFS')throw e}
}
`;
test('original npm trees load exact Rollup and CSS twins on demand and offline after reopen', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await withRegistry(
    (_req, res) => res.writeHead(404).end(),
    async (dir) => {
      const input = await setup(page, dir);
      const bodies = await archives(input.origin);
      const twins: string[] = [];
      let missing = true;
      await page.context().route('**/npm-registry/**', async (route) => {
        const path = decodeURIComponent(
          new URL(route.request().url()).pathname.slice('/npm-registry'.length),
        );
        if (path.includes('wasm')) twins.push(path);
        const body = missing && path === '/lightningcss-wasm' ? undefined : bodies.get(path);
        await route.fulfill(
          body
            ? {
                body,
                contentType: path.endsWith('.tgz')
                  ? 'application/octet-stream'
                  : 'application/json',
              }
            : { status: 404 },
        );
      });
      const options = {
        workspaceId: 'npm-twins',
        registryOrigin: input.origin,
        template: 'hidden-empty',
        persistence: 'required',
        namespace: 'npm-twins',
      } as const;
      await gotoHarness(page);
      await bootOwner(page, options);
      const run = async (line: string) => {
        const r = await execLine(page, line);
        expect(r.exit, r.out).toBe(0);
        return r.out.trim();
      };
      try {
        await page.evaluate(
          async ({ url, unpack, use, fixtureUrl }) => {
            const f = await import(/* @vite-ignore */ fixtureUrl);
            await f.writeProjectText(
              '/scratch/unpack.cjs',
              `${unpack}\nfs.writeFileSync("app/use.mjs",${JSON.stringify(use)});`,
            );
            await f.writeProjectText(
              '/scratch/child.cjs',
              `require('node:child_process').spawn('node',['app/use.mjs'],{stdio:'inherit'}).on('close',code=>process.exitCode=code);`,
            );
            const body = new Uint8Array(await (await fetch(url)).arrayBuffer());
            await f.currentProject().files.writeFile('/npm.bin', body, { expectedVersion: null });
          },
          { ...input, use, fixtureUrl: sealedWorkbenchFixtureUrl },
        );
        await run('node unpack.cjs npm.bin /tmp/npm');
        await run(
          'node /tmp/npm/bin/npm-cli.js install --prefix app rollup@4.63.1 lightningcss@1.32.0 other-rollup@npm:rollup@4.63.2 other-css@npm:lightningcss@1.33.0',
        );
        const inspect = `node -e 'const fs=require("fs");for(const name of ["package-lock.json","node_modules/.package-lock.json","node_modules/rollup/dist/native.js","node_modules/lightningcss/node/index.js"])console.log(require("crypto").createHash("sha256").update(fs.readFileSync("app/"+name)).digest("hex"))'`;
        const before = await run(inspect);
        expect(twins).toEqual([]);
        const failure = await execLine(
          page,
          `node -e 'require("./app/node_modules/lightningcss")'`,
        );
        expect(failure.exit).toBe(1);
        expect(failure.out).toContain('lightningcss@1.32.0');
        expect(failure.out).toContain('missing-twin');
        missing = false;
        // Native Node 24.16.0, identical bundle/transform inputs on both releases.
        const expected = ['4.63.1', '4.63.2'].map((v) =>
          JSON.stringify([
            v,
            'const x = 1 + 2;\n\nexport { x };\n',
            '.a{color:red}',
            '.a{color:red}',
          ]),
        );
        const check = async (line: string) =>
          expect((await run(line)).split(/\r?\n/)).toEqual(expected);
        await check('node child.cjs');
        expect(twins.filter((t) => t.endsWith('.tgz')).sort()).toEqual(
          [...bodies.keys()].filter((t) => t.includes('wasm') && t.endsWith('.tgz')).sort(),
        );
        twins.length = 0;
        await check('node app/use.mjs');
        expect(await run(inspect)).toEqual(before);
        await closeOwner(page);
        await page.reload();
        await bootOwner(page, options);
        await check('node app/use.mjs');
        expect(twins).toEqual([]);
      } finally {
        await closeOwner(page);
      }
    },
  );
});
