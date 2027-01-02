// Probe, not a lane row (it would pin the gap). Copy to tests/no-coi/, set TMPDIR, run `pnpm exec playwright test
// --config playwright.no-coi.config.ts --project=chromium <it>` on `main`, and on the branch of PR #2359 for its output.
// No-COI `toolchain.install`, `npm install` typed in the no-COI terminal and npm 11.21.3, over the same projects:
// 1. `ignore-scripts=true` of an `.npmrc`, nothing installed yet;
// 2. an installed project, `index.js` of its package changed since: of `plain` by hand, no `.npmrc`; of `scripted` by its
//    postinstall, then `ignore-scripts=true` in the project's `.npmrc`.
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import type { ToolchainSandbox } from '../../packages/rifty/src/index.ts';
import { extractNpm } from '../browser-unit/fixtures/npm-express/oracle.ts';
import { test } from './fixtures/test.ts';

const PACKAGES: Record<string, object> = {
  scripted: { scripts: { postinstall: 'echo changed > index.js' } },
  plain: {},
};
const published = Object.entries(PACKAGES).map(([name, fields]) => {
  const manifest = { name, version: '1.0.0', ...fields };
  const member = (path: string, text: string) => {
    const body = new TextEncoder().encode(text);
    return [buildHeader(`package/${path}`, body.length), padToBlock(body)];
  };
  const files = [
    ...member('package.json', JSON.stringify(manifest)),
    ...member('index.js', 'published\n'),
  ];
  const archive = gzipSync(concat(...files, TAR_TRAILER));
  const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;
  return { name, manifest, archive, integrity };
});

/** A registry for both, and npm over a directory. */
async function start(page: Page) {
  const server = createServer((request, response) => {
    response.setHeader('access-control-allow-origin', '*');
    const found = published.find(({ name }) => request.url!.startsWith(`/${name}`));
    if (!found) return response.writeHead(404).end('{}');
    if (request.url!.endsWith('.tgz')) return response.end(found.archive);
    const { name, manifest, integrity } = found;
    const dist = { tarball: `${origin}/${name}/-/${name}-1.0.0.tgz`, integrity };
    const versions = { '1.0.0': { ...manifest, dist } };
    response.end(JSON.stringify({ name, 'dist-tags': { latest: '1.0.0' }, versions }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await page.context().route('**/npm-registry/**', (route) => {
    const { pathname } = new URL(route.request().url());
    return route.continue({ url: `${origin}${pathname.slice('/npm-registry'.length)}` });
  });
  const scratch = mkdtempSync(join(tmpdir(), 'toolchain-install-'));
  extractNpm(scratch);
  const env = {
    ...{ PATH: process.env.PATH, HOME: join(scratch, 'home') },
    ...{ npm_config_cache: join(scratch, 'cache'), npm_config_registry: `${origin}/` },
    ...{ npm_config_update_notifier: 'false', npm_config_audit: 'false' },
  };
  const npm = (cwd: string, home = env.HOME) =>
    new Promise<string>((resolve) => {
      const args = [join(scratch, 'package/bin/npm-cli.js'), 'install'];
      execFile(process.execPath, args, { cwd, env: { ...env, HOME: home } }, (error) =>
        resolve(`exit ${error ? error.code : 0}`),
      );
    });
  const close = () => {
    server.close();
    rmSync(scratch, { recursive: true, force: true });
  };
  await page.goto('/no-coi-harness.html');
  return { npm, scratch, close };
}
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const project = (fields: object) => JSON.stringify({ name: 'app', version: '1.0.0', ...fields });

const PROJECTS: Record<string, object> = {
  'a required package with a script': { dependencies: { plain: '1.0.0', scripted: '1.0.0' } },
  'an optional package with a script': {
    ...{ dependencies: { plain: '1.0.0' }, optionalDependencies: { scripted: '1.0.0' } },
  },
  "the project's own postinstall": {
    ...{ dependencies: { plain: '1.0.0' }, scripts: { postinstall: 'echo ran > ran' } },
  },
};
test('ignore-scripts of an .npmrc', async ({ page }) => {
  const { npm, scratch, close } = await start(page);
  try {
    const forms = Object.entries(PROJECTS).flatMap(([name, fields]) =>
      ['project', 'user'].map((of) => ({ name, text: project(fields), of })),
    );
    for (const [i, { name, text, of }] of forms.entries()) {
      const [root, home] = [join(scratch, `s${i}`), join(scratch, `h${i}`)];
      put(join(root, 'package.json'), text);
      put(join(of === 'user' ? home : root, '.npmrc'), 'ignore-scripts=true\n');
      const end = await npm(root, home);
      const has = ['plain', 'scripted'].filter((one) =>
        existsSync(join(root, 'node_modules', one)),
      );
      const script =
        existsSync(join(root, 'ran')) ||
        (has.includes('scripted') &&
          readFileSync(join(root, 'node_modules/scripted/index.js'), 'utf8') === 'changed\n');
      console.log(
        `1 | ${name} | ${of}'s .npmrc | npm | ${end}, ${has.join(' and ')} there, ${script ? 'a' : 'no'} script ran`,
      );
    }
    const lines = await page.evaluate(
      async ({ workspace, forms }) => {
        const { createSandbox } = await import(`/@fs${workspace}/packages/rifty/src/index.ts`);
        const out: string[] = [];
        for (const [i, { name, text, of }] of forms.entries())
          for (const by of ['typed npm install', 'toolchain.install']) {
            const sandbox = (await createSandbox({
              ...{ requireCrossOriginIsolation: false, serviceWorkerUrl: '/sw.js' },
              storage: { namespace: `${by.split(' ')[0]}-${i}`, persistence: 'required' },
              toolchain: {
                registryUrl: '/npm-registry',
                workerUrl: `/@fs${workspace}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
              },
            })) as ToolchainSandbox;
            const stderr: string[] = [];
            sandbox.runtime.on((event: { type: string; chunk?: string }) => {
              if (event.type === 'stderr') stderr.push(event.chunk ?? '');
            });
            try {
              const at = of === 'user' ? '/home/rifty' : '/p';
              for (const dir of ['/p', at]) await sandbox.fs.mkdir(dir, { recursive: true });
              await sandbox.fs.writeFile('/p/package.json', text);
              await sandbox.fs.writeFile(`${at}/.npmrc`, 'ignore-scripts=true\n');
              const end =
                by === 'toolchain.install'
                  ? await sandbox.toolchain
                      .install({ cwd: '/p', registryUrl: '/npm-registry' })
                      .then(
                        () => 'resolves',
                        (error: Error) => `rejects "${error.message}"`,
                      )
                  : `exit ${(await sandbox.project({ root: '/p' }).run('npm install').completion).exitCode}`;
              const read = (path: string) =>
                sandbox.fs.readFile(path, 'utf8').then(
                  (file: string) => file,
                  () => undefined,
                );
              const has = [];
              for (const one of ['plain', 'scripted'])
                if (await read(`/p/node_modules/${one}/package.json`)) has.push(one);
              const script =
                (await read('/p/ran')) !== undefined ||
                (await read('/p/node_modules/scripted/index.js')) === 'changed\n';
              const said = by === 'toolchain.install' && stderr.join('').trim();
              out.push(
                `1 | ${name} | ${of}'s .npmrc | ${by} | ${end}, ${has.join(' and ') || 'nothing'} there, ${script ? 'a' : 'no'} script ran${said ? `, stderr "${said}"` : ''}`,
              );
            } finally {
              await sandbox.dispose();
            }
          }
        return out;
      },
      { workspace: process.cwd(), forms },
    );
    for (const line of lines) console.log(line);
  } finally {
    close();
  }
});

const STATES = [
  'the same project',
  'the same project, a second install',
  'the same project, a new session',
  'a copy by fs.cpSync',
  'a copy by cp -r',
];
test('an installed project', async ({ page }) => {
  const { npm, scratch, close } = await start(page);
  try {
    let n = 0;
    for (const name of ['plain', 'scripted'])
      for (const state of STATES.filter((one) => !one.includes('session'))) {
        const made = join(scratch, `p${++n}`);
        put(join(made, 'package.json'), project({ dependencies: { [name]: '1.0.0' } }));
        await npm(made);
        if (name === 'plain') put(join(made, 'node_modules/plain/index.js'), 'changed\n');
        const root = state.startsWith('a copy') ? `${made}-copy` : made;
        if (state.includes('cpSync')) cpSync(made, root, { recursive: true });
        if (state.includes('cp -r')) execFileSync('cp', ['-r', made, root]);
        if (name === 'scripted') put(join(root, '.npmrc'), 'ignore-scripts=true\n');
        const ends = [await npm(root)];
        if (state.includes('second')) ends.push(await npm(root));
        const left = readFileSync(join(root, `node_modules/${name}/index.js`), 'utf8').trim();
        console.log(`2 | ${name} | ${state} | npm | ${ends.join(', ')} | index.js ${left}`);
      }
    const lines = await page.evaluate(
      async ({ workspace, states }) => {
        const { createSandbox } = await import(`/@fs${workspace}/packages/rifty/src/index.ts`);
        const stderr: string[] = [];
        const open = async () => {
          const opened = (await createSandbox({
            ...{ requireCrossOriginIsolation: false, serviceWorkerUrl: '/sw.js' },
            storage: { namespace: 'installed', persistence: 'required' },
            toolchain: {
              registryUrl: '/npm-registry',
              workerUrl: `/@fs${workspace}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          })) as ToolchainSandbox;
          opened.runtime.on((event: { type: string; chunk?: string }) => {
            if (event.type === 'stderr') stderr.push(event.chunk ?? '');
          });
          return opened;
        };
        let sandbox = await open();
        const typed = async (root: string, line: string) =>
          `exit ${(await sandbox.project({ root }).run(line).completion).exitCode}`;
        const out: string[] = [];
        try {
          let n = 0;
          for (const name of ['plain', 'scripted'])
            for (const state of states)
              for (const by of ['typed npm install', 'toolchain.install']) {
                const made = `/a${++n}`;
                const root = state.startsWith('a copy') ? `/b${n}` : made;
                const text = { name: 'app', version: '1.0.0', dependencies: { [name]: '1.0.0' } };
                await sandbox.fs.mkdir(made, { recursive: true });
                await sandbox.fs.writeFile(`${made}/package.json`, JSON.stringify(text));
                const ends = [await typed(made, 'npm install')];
                if (name === 'plain')
                  await sandbox.fs.writeFile(`${made}/node_modules/plain/index.js`, 'changed\n');
                const copy = `require('fs').cpSync('${made}', '${root}', { recursive: true })`;
                if (state.includes('cpSync')) {
                  await sandbox.fs.writeFile(`/copy${n}.cjs`, copy);
                  ends.push(await typed('/', `node /copy${n}.cjs`));
                }
                if (state.includes('cp -r')) ends.push(await typed('/', `cp -r ${made} ${root}`));
                if (name === 'scripted')
                  await sandbox.fs.writeFile(`${root}/.npmrc`, 'ignore-scripts=true\n');
                if (state.includes('session')) {
                  await sandbox.dispose();
                  sandbox = await open();
                }
                const read = async () =>
                  (
                    await sandbox.fs.readFile(`${root}/node_modules/${name}/index.js`, 'utf8')
                  ).trim();
                if (ends.some((end) => end !== 'exit 0') || (await read()) !== 'changed')
                  throw new Error(`${name}, ${state}: not set up: ${ends.join()}`);
                stderr.length = 0;
                const seen: string[] = [];
                for (let i = state.includes('second') ? 2 : 1; i > 0; i--)
                  seen.push(
                    by === 'toolchain.install'
                      ? await sandbox.toolchain
                          .install({ cwd: root, registryUrl: '/npm-registry' })
                          .then(
                            () => 'resolves',
                            (error: Error) =>
                              `rejects ${/npm-client\S*/.exec(error.message)?.[0] ?? error.message}`,
                          )
                      : await typed(root, 'npm install'),
                  );
                const said =
                  by === 'toolchain.install' ? `, stderr "${stderr.join('').trim()}"` : '';
                out.push(
                  `2 | ${name} | ${state} | ${by} | ${seen.join(', ')}${said} | index.js ${await read()}`,
                );
              }
        } finally {
          await sandbox.dispose();
        }
        return out;
      },
      { workspace: process.cwd(), states: STATES },
    );
    for (const line of lines) console.log(line);
  } finally {
    close();
  }
});
