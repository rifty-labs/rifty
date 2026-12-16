import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { type Page, expect } from '@playwright/test';
import { registryUpstream } from '../../../../tools/registry/src/registry-mode.ts';
import { STEP_URL, UNPACK, serveSteps } from '../zlib-scenario.ts';
import { archive, cli, manifest, withRegistry } from './oracle.ts';

const inspect = readFileSync(new URL('./inspect.cjs', import.meta.url), 'utf8');
const serve = readFileSync(new URL('./serve.cjs', import.meta.url), 'utf8');

function recordings() {
  const bytes = brotliDecompressSync(readFileSync(archive));
  let offset = bytes.indexOf(10) + 1;
  const index: [string, number][] = JSON.parse(bytes.toString('utf8', 0, offset));
  const responses = new Map<string, Buffer>();
  for (const [key, size] of index) {
    responses.set(key, bytes.subarray(offset, offset + size));
    offset += size;
  }
  expect(offset).toEqual(bytes.length);
  return responses;
}

async function setup(page: Page, dir: string) {
  const files = new Map<string, Buffer>();
  const exec: string[] = [];
  const root = join(dir, 'package');
  for (const path of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    const stat = statSync(join(root, path));
    if (!stat.isFile()) continue;
    files.set(path, readFileSync(join(root, path)));
    if (stat.mode & 0o111) exec.push(path);
  }
  await serveSteps(page, () => new Map([['npm', { files }]]));
  return {
    origin: new URL(registryUpstream({})).origin,
    url: `${STEP_URL}npm`,
    unpack: `${UNPACK}
for(const file of ${JSON.stringify(exec)}) fs.chmodSync(path.join(dir,file),0o755);
fs.mkdirSync('app');
fs.writeFileSync('app/package.json',${JSON.stringify(manifest)});
fs.writeFileSync('app/serve.cjs',${JSON.stringify(serve)});
fs.writeFileSync('inspect.cjs',${JSON.stringify(inspect)});
`,
  };
}

export interface Output {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}
interface Install {
  command: Output;
  inspect: Output;
}
interface Result {
  install: Install;
  serve: Output;
  ci?: Install;
}

// Captured from the pinned npm CLI. Its npm-pick-manifest selects 12.2.3 on Node
// 24.16.0 but 11.21.3 on rifty's v24.0.0 (ADR-0345). npm 12 needs ^24.15.0 on 24.
const notice = `npm notice
npm notice New major version of npm available! 11.21.3 -> 12.2.3
npm notice Changelog: https://github.com/npm/cli/releases/tag/v12.2.3
npm notice To update run: npm install -g npm@12.2.3
npm notice
`;
const duration = (s: string) => s.replace(/ in \d+(?:\.\d+)?(?:ms|s|m)\n/, ' in <time>\n');

export async function expressTable(
  page: Page,
  host: 'workbench' | 'sdk',
  run: (input: Awaited<ReturnType<typeof setup>>) => Promise<Result>,
) {
  const responses = recordings();
  const hits = new Set<string>();
  await withRegistry(
    (req, res) => {
      const key = `${req.method} ${req.url}`;
      hits.add(key);
      req.resume();
      const body = responses.get(key);
      if (!body) return res.writeHead(404).end();
      res.setHeader(
        'content-type',
        key.endsWith('.tgz') ? 'application/octet-stream' : 'application/json',
      );
      res.setHeader('content-length', body.length);
      res.end(body);
    },
    async (dir, origin, node) => {
      writeFileSync(join(dir, 'app/serve.cjs'), serve);
      writeFileSync(join(dir, 'inspect.cjs'), inspect);
      const input = await setup(page, dir);
      const oracle = async (args: string[]) => {
        const command = await node([cli, ...args]);
        const tree = await node(['../inspect.cjs']);
        return { command, tree: JSON.parse(tree.stdout) };
      };
      const install = await oracle(['install', 'express']);
      const answer = await node(['serve.cjs']);
      expect(answer).toMatchObject({ stdout: '200 hello express\n', stderr: '' });
      // A no-op cannot pass as ci. Both projects start it with this extra file.
      if (host === 'sdk') writeFileSync(join(dir, 'app/node_modules/stale'), 'stale');
      const ci = host === 'sdk' ? await oracle(['ci']) : undefined;
      expect(hits).toEqual(new Set(responses.keys()));
      hits.clear();
      await page.context().route(`${input.origin}/**`, (route) => route.abort());
      await page.context().route('**/npm-registry/**', (route) => {
        const path = new URL(route.request().url()).pathname.slice('/npm-registry'.length);
        return route.continue({ url: origin + path });
      });
      const actual = await run(input);
      expect(await page.evaluate(() => crossOriginIsolated)).toBe(host === 'workbench');
      function compare(guest: Install, expected: typeof install, delta: string) {
        expect(guest.command.exitCode, guest.command.stderr).toBe(0);
        expect(duration(guest.command.stdout)).toEqual(duration(expected.command.stdout));
        // Only Node reports npm 12.2.3. See the captured notice and engine gate above.
        expect(expected.command.stderr).toBe(delta);
        expect(guest.command.stderr).toBe('');
        expect(guest.inspect.exitCode, guest.inspect.stderr).toBe(0);
        expect(guest.inspect.stderr).toBe('');
        expect(JSON.parse(guest.inspect.stdout)).toEqual(expected.tree);
      }
      compare(actual.install, install, notice);
      expect(actual.serve).toMatchObject({
        exitCode: 0,
        stdout: answer.stdout,
        stderr: answer.stderr,
      });
      if (ci) {
        if (!actual.ci) throw Error('missing npm ci outcome');
        compare(actual.ci, ci, '');
      }
      expect(hits).toEqual(new Set(responses.keys()));
    },
  );
}
