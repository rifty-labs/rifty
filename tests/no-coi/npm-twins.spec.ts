import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { withRegistry } from '../browser-unit/fixtures/npm-express/oracle.ts';
import { setup } from '../browser-unit/fixtures/npm-express/scenario.ts';
import { archives, rollupFiles } from '../browser-unit/fixtures/npm-express/twins.ts';
import { expect, test } from './fixtures/test.ts';

test('SDK prepares original npm twins at each Node launch, including children and resident bins', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(240_000);
  let bodies: Map<string, Buffer>;
  const twins: string[] = [];
  await withRegistry(
    (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Headers', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
        res.writeHead(204).end();
        return;
      }
      const path = decodeURIComponent((req.url ?? '').split('?')[0] ?? '');
      if (path.includes('wasm')) twins.push(path);
      const body = bodies.get(path);
      if (!body) return res.writeHead(404).end();
      res.setHeader(
        'Content-Type',
        path.endsWith('.tgz') ? 'application/octet-stream' : 'application/json',
      );
      res.end(body);
      if (path.includes('wasm')) bodies.delete(path);
    },
    async (dir, base) => {
      const input = await setup(page, dir);
      bodies = await archives(input.origin);
      await page.goto('/no-coi-harness.html');
      const npm = await page.evaluateHandle(
        async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer()),
        input.url,
      );
      // Interception disables Chromium's module cache on every Worker startup.
      await page.unrouteAll();
      const result = await page.evaluate(
        async ({ root, origin, base, npm, unpack }) => {
          const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
          const open = () =>
            createSandbox({
              requireCrossOriginIsolation: false,
              serviceWorkerUrl: '/sw.js',
              storage: { namespace: 'sdk-npm-twins', persistence: 'required' },
              toolchain: {
                registryOrigin: origin,
                registryUrl: base,
                workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
              },
            });
          let s = await open();
          try {
            const cwd = '/ss/app';
            const run = async (line: string, root = '/ss') => {
              const r = await s.project({ root }).run(line).completion;
              if (r.status !== 'exited' || r.exitCode !== 0) throw Error(JSON.stringify(r));
              return r.stdout.trim();
            };
            await s.fs.writeFile('/ss/npm.bin', npm);
            await s.fs.writeFile('/ss/unpack.cjs', unpack);
            await run('node unpack.cjs npm.bin npm');
            await s.fs.writeFile(
              '/ss/app/build.cjs',
              `
const r=require('rollup/parseAst').parseAst('export const x=1').body[0].type;
const css=require('paint').transform({filename:'test.css',code:Buffer.from('.a{color:#ff0000}'),minify:true}).code.toString();
const file=require.resolve('paint');
try {require('fs').writeFileSync(file,'mutable');throw Error('mutable twin')}catch(e){if(e.code!=='EROFS')throw e}
console.log(r,css);module.exports=r+' '+css;`,
            );
            const chain = await run(
              'node npm/bin/npm-cli.js install --prefix app rollup@4.63.1 paint@npm:lightningcss@1.32.0 && node app/build.cjs',
            );
            const miss = await s
              .project({ root: '/ss' })
              .run(`node -e 'require("./app/node_modules/paint")'`).completion;
            s.dispose();
            s = await open();
            // A fork may receive both messages before the worker imports its twin rules.
            await s.fs.writeFile(
              '/ss/app/ipc.cjs',
              'process.on("message", ({value}) => { if (value === 42) require("./build.cjs") })',
            );
            await s.fs.writeFile(
              '/ss/fork.cjs',
              `const c=require("child_process").fork("app/ipc.cjs");
c.on("close",code=>process.exitCode=code);
c.send({value:42});
c.disconnect();`,
            );
            const fork = await run('node fork.cjs');
            const child = await run(
              `node -e 'require("child_process").spawn(process.execPath,["app/build.cjs"],{stdio:"inherit"}).on("close",code=>process.exitCode=code)'`,
            );
            await s.fs.writeFile(
              '/ss/child.cjs',
              `require("child_process").spawn(process.execPath,["app/build.cjs"],{stdio:"inherit"}).on("close",code=>process.exitCode=code)`,
            );
            const grandchild = await run(
              `node -e 'require("child_process").spawn(process.execPath,["child.cjs"],{stdio:"inherit"}).on("close",code=>process.exitCode=code)'`,
            );
            const nested = await run('cd app && node build.cjs');
            await s.fs.writeFile('/ss/app/index.js', 'require("./build.cjs")');
            const directory = await run('node app');
            await run(`node -e 'require("fs").symlinkSync("app/build.cjs","linked.cjs")'`);
            const linked = await run('node linked.cjs');
            await s.fs.writeFile('/ss/app/input.js', 'export const x=1;');
            const bin = await s.toolchain.runBin({
              cwd,
              binPath: `${cwd}/node_modules/.bin/rollup`,
              args: ['input.js', '-o', 'result.js'],
            });
            const output = await run('cat result.js', cwd);
            await s.fs.writeFile(
              `${cwd}/start.cjs`,
              `#!/usr/bin/env node\nrequire('http').createServer((_,res)=>res.end(require('./build.cjs'))).listen(5099)`,
            );
            await run(
              `node -e 'const f=require("fs");f.chmodSync("start.cjs",493);f.symlinkSync("../../start.cjs","node_modules/.bin/local-server")'`,
              cwd,
            );
            const server = await s.toolchain.startBin({
              cwd,
              binPath: `${cwd}/node_modules/.bin/local-server`,
              args: [],
              port: 5099,
            });
            const reply = await fetch(server.previewUrl);
            return {
              chain,
              miss: JSON.stringify(miss),
              fork,
              child,
              grandchild,
              nested,
              directory,
              linked,
              exit: bin.exitCode,
              output,
              status: reply.status,
              body: await reply.text(),
            };
          } finally {
            s.dispose();
          }
        },
        { ...input, base, npm, root: process.cwd() },
      );
      const expected = 'ExportNamedDeclaration .a{color:red}';
      expect(result.chain).toContain(expected);
      expect(result.miss).toContain('lightningcss@1.32.0');
      expect(result.miss).toContain('npm install');
      expect(result.miss).toContain('from the project');
      expect(result).toMatchObject({
        fork: expected,
        child: expected,
        grandchild: expected,
        nested: expected,
        directory: expected,
        linked: expected,
        exit: 0,
        status: 200,
        body: expected,
      });
      expect(result.output).toContain('const x=1;');
      expect(twins.sort()).toEqual(
        [
          '/lightningcss-wasm',
          '/lightningcss-wasm/-/lightningcss-wasm-1.32.0.tgz',
          '/@rollup/wasm-node',
          '/@rollup/wasm-node/-/wasm-node-4.63.1.tgz',
        ].sort(),
      );
    },
  );
});

test('stopping an SDK command cancels it while twin metadata is held', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  const held = Promise.withResolvers<void>();
  await withRegistry(
    (_req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      held.resolve();
    },
    async (_dir, base) => {
      await page.goto('/no-coi-harness.html');
      const session = await page.evaluateHandle(
        async ({ root, origin, base, files }) => {
          const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
          const s = await createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            toolchain: {
              registryOrigin: origin,
              registryUrl: base,
              workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          });
          for (const [path, body] of Object.entries(files))
            await s.fs.writeFile(`/ss/${path}`, body);
          return {
            s,
            run: s
              .project({ root: '/ss' })
              .run(
                `echo saved > before && node -e 'require("./node_modules/rollup/dist/native.js")'`,
              ),
          };
        },
        {
          root: process.cwd(),
          origin: new URL(registryUpstream({})).origin,
          base,
          files: sdkFiles(),
        },
      );
      try {
        await held.promise;
        const result = await session.evaluate(({ run }) => run.stop());
        expect(result).toMatchObject({
          status: 'cancelled',
          worker: 'retained',
          effects: { applied: 'yes' },
        });
        expect(await session.evaluate(({ s }) => s.fs.readFile('/ss/before', 'utf8'))).toBe(
          'saved\n',
        );
        expect(result.stderr).toBe('');
        // A retained bin has exited. Its guest timers no longer dispatch callbacks.
        const next = await session.evaluate(async ({ s }) => {
          const binPath = '/plain/node_modules/.bin/finish';
          await s.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../finish/main.cjs');\n");
          await s.fs.writeFile('/plain/node_modules/finish/main.cjs', 'module.exports=1');
          await s.toolchain.runBin({ cwd: '/plain', binPath, args: [] });
          return s
            .project({ root: '/ss' })
            .run(`node -e 'require("./node_modules/rollup/dist/native.js")'`).completion;
        });
        expect(next.stderr).toContain('no response headers for 30000ms');
      } finally {
        await session.evaluate(({ s }) => s.dispose());
      }
    },
  );
});

function sdkFiles() {
  return {
    ...rollupFiles(),
    'node_modules/.package-lock.json': JSON.stringify({
      packages: { 'node_modules/rollup': { version: '4.63.1' } },
    }),
  };
}

test('a child and a grandchild share one progressing 31 s download across SW requests', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(180_000);
  const origin = new URL(registryUpstream({})).origin;
  const bodies = await archives(origin);
  const hits: string[] = [];
  await withRegistry(
    (req, res) => {
      const path = decodeURIComponent(req.url ?? '');
      const body = bodies.get(path);
      if (!body) return res.writeHead(404).end();
      hits.push(path);
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (!path.endsWith('.tgz')) return res.end(body);
      res.write(body.subarray(0, 1024));
      const middle = setTimeout(() => res.write(body.subarray(1024, 2048)), 15_000);
      const finish = setTimeout(() => res.end(body.subarray(2048)), 31_000);
      res.on('close', () => {
        clearTimeout(middle);
        clearTimeout(finish);
      });
    },
    async (_dir, base) => {
      await page.goto('/no-coi-harness.html');
      const result = await page.evaluate(
        async ({ root, base, origin, files }) => {
          const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
          const s = await createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            toolchain: {
              registryOrigin: origin,
              registryUrl: base,
              workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          });
          try {
            for (const [path, body] of Object.entries(files))
              await s.fs.writeFile(`/ss/app/${path}`, body);
            const spawn = `function run(...args){require("child_process").spawn(process.execPath,args,{stdio:"inherit"}).on("close",c=>{if(c!==0)process.exitCode=1})}`;
            await s.fs.writeFile(
              '/ss/parent.cjs',
              `${spawn};run("app/use.cjs","child");run("bridge.cjs")`,
            );
            await s.fs.writeFile('/ss/bridge.cjs', `${spawn};run("app/use.cjs","grandchild")`);
            await s.fs.writeFile(
              '/ss/app/use.cjs',
              `const native=require('./node_modules/rollup/dist/native.js');console.log(process.argv[2],native.xxhashBase16(Buffer.from("rifty")))`,
            );
            return await s.project({ root: '/ss' }).run('node parent.cjs').completion;
          } finally {
            s.dispose();
          }
        },
        { root: process.cwd(), base, origin, files: sdkFiles() },
      );
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout.trim().split(/\r?\n/).sort()).toEqual([
        'child cdc72e389be743ab9706abc892db74a1',
        'grandchild cdc72e389be743ab9706abc892db74a1',
      ]);
      expect(hits).toEqual(['/@rollup/wasm-node', '/@rollup/wasm-node/-/wasm-node-4.63.1.tgz']);
    },
  );
});

test('an SDK eval child requests only the twin it resolves, and only at use', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  const hits: string[] = [];
  await withRegistry(
    (req, res) => {
      hits.push(decodeURIComponent(req.url ?? ''));
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.writeHead(404).end();
    },
    async (_dir, base) => {
      await page.goto('/no-coi-harness.html');
      const session = await page.evaluateHandle(
        async ({ root, origin, base, files }) => {
          const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
          const s = await createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            toolchain: {
              registryOrigin: origin,
              registryUrl: base,
              workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          });
          for (const [path, body] of Object.entries(files))
            await s.fs.writeFile(`/ss/app/${path}`, body);
          await s.fs.writeFile(
            '/ss/child.cjs',
            `require('child_process').spawn(process.execPath,['-e',process.argv[2]],{cwd:'/ss/app',stdio:'inherit'}).on('close',code=>process.exitCode=code)`,
          );
          const project = s.project({ root: '/ss' });
          return {
            s,
            run: (source: string) => project.run(`node child.cjs '${source}'`).completion,
          };
        },
        {
          root: process.cwd(),
          base,
          origin: new URL(registryUpstream({})).origin,
          files: {
            ...rollupFiles(),
            'node_modules/.package-lock.json': JSON.stringify({
              packages: {
                'node_modules/rollup': { version: '4.63.1' },
                'node_modules/other': { name: 'rollup', version: '4.63.2' },
              },
            }),
          },
        },
      );
      try {
        expect(await session.evaluate(({ run }) => run('1'))).toMatchObject({
          exitCode: 0,
          stderr: '',
        });
        expect(hits).toEqual([]);
        const failed = await session.evaluate(({ run }) =>
          run('process.chdir("/");require("./node_modules/rollup/dist/native.js")'),
        );
        expect(failed.exitCode).toBe(1);
        expect(failed.stderr).toContain('rollup@4.63.1');
        expect(hits).toEqual(['/@rollup/wasm-node']);
      } finally {
        await session.evaluate(({ s }) => s.dispose());
      }
    },
  );
});

test('original npm script sh enforces allowedCommands and its Node child loads a cold Rollup twin', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  const image = buildNpmImage();
  const origin = new URL(registryUpstream({})).origin;
  const bodies = await archives(origin);
  const hits: string[] = [];
  await page.goto('/no-coi-harness.html');
  await page.context().route('**/npm.bin', (r) => r.fulfill({ body: image }));
  await page.context().route('**/npm-registry/**', async (route) => {
    const path = decodeURIComponent(
      new URL(route.request().url()).pathname.slice('/npm-registry'.length),
    );
    const body = bodies.get(path);
    if (path.includes('wasm')) hits.push(path);
    await route.fulfill(
      body
        ? {
            body,
            contentType: path.endsWith('.tgz') ? 'application/octet-stream' : 'application/json',
          }
        : { status: 404 },
    );
  });
  const result = await page.evaluate(
    async ({ root, origin }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const s = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          npmImageUrl: '/npm.bin',
          registryOrigin: origin,
          registryUrl: '/npm-registry',
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await s.fs.writeFile(
          '/ss/package.json',
          JSON.stringify({ name: 'root', private: true, scripts: { build: 'node app/build.cjs' } }),
        );
        await s.fs.writeFile('/ss/app/package.json', '{"name":"app","private":true}');
        await s.fs.writeFile(
          '/ss/app/build.cjs',
          `
const fs=require('node:fs');
const api=require('rollup/parseAst');
const binding=require.resolve('./node_modules/rollup/dist/native.js');
if(!binding.startsWith('/.rifty-twins+'))throw Error(binding);
console.log(process.env.npm_lifecycle_event,api.parseAst('export const x=1').body[0].type);
for(const path of [binding,'/usr/local/bin/npm']){
 try{fs.writeFileSync(path,'overwrite');throw Error('mutable '+path)}catch(error){if(error.code!=='EROFS')throw error}
}`,
        );
        const project = s.project({ root: '/ss', allowedCommands: ['npm', 'node'] });
        const install = await project.run('npm install --prefix app rollup@4.63.1').completion;
        if (install.exitCode !== 0) throw Error(JSON.stringify(install));
        const denied = await s
          .project({ root: '/ss', allowedCommands: ['npm'] })
          .run('npm run build').completion;
        const build = await project.run('npm run build').completion;
        return { denied, build };
      } finally {
        s.dispose();
      }
    },
    { root: process.cwd(), origin },
  );
  expect(result.denied.exitCode).toBe(1);
  expect(result.denied.stderr).toContain('Command is prohibited: node');
  expect(result.build.exitCode, result.build.stderr).toBe(0);
  expect(result.build.stdout).toContain('build ExportNamedDeclaration');
  expect(hits).toEqual(['/@rollup/wasm-node', '/@rollup/wasm-node/-/wasm-node-4.63.1.tgz']);
});
