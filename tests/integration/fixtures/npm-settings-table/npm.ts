/** npm 11.21.3 over a row: only its connections go to a local server instead of the network. */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { extractNpm } from '../../../browser-unit/fixtures/npm-express/oracle.ts';
import { type Reading, answer, leftOf, manifestOf, reading } from './registry.ts';
import type { Row } from './rows.ts';

const redirect = (port: number) => `
const http = require('node:http');
const { request } = http;
const redirected = (options, listener) => {
  const { protocol, hostname, port, path, method, auth, headers } = options;
  const address = new URL(path, protocol + '//' + hostname + (port ? ':' + port : ''));
  const asked = { ...headers, host: 'local', 'x-asked': address.href };
  return request({ host: '127.0.0.1', port: ${port}, path: '/', method, auth, headers: asked }, listener);
};
http.request = redirected;
require('node:https').request = redirected;
`;

export async function npmReader(): Promise<{
  read(row: Row): Promise<Reading>;
  close(): Promise<void>;
}> {
  const scratch = await mkdtemp(join(tmpdir(), 'npm-settings-table-'));
  extractNpm(scratch);
  const asked = new Map<string, string[]>();
  const server = createServer((request, response) => {
    const address = String(request.headers['x-asked']);
    const run = /^run-\d+/.exec(String(request.headers['user-agent']))![0];
    asked.get(run)!.push(`${address} ${request.headers.authorization ?? '-'}`);
    const body = answer(address);
    response.writeHead(body === null ? 404 : 200).end(body ?? '{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const preload = join(scratch, 'redirect.cjs');
  await writeFile(preload, redirect((server.address() as AddressInfo).port));
  let runs = 0;
  return {
    async read({ files, env, args, cwd = '', lock, optional, isOld, with: more }) {
      const run = `run-${++runs}`;
      const root = join(scratch, run);
      const real = (text: string) => text.replace(/<(project|home|usr)>/g, `${root}/$1`);
      const write = async (path: string, text: string) => {
        await mkdir(dirname(real(path)), { recursive: true });
        await writeFile(real(path), real(text));
      };
      await write('<project>/package.json', manifestOf({ optional, with: more }));
      if (lock !== undefined) await write('<project>/package-lock.json', lock);
      for (const [path, text] of Object.entries(files)) await write(path, text);
      for (const path of ['<home>', '<usr>', `<project>/${cwd}`])
        await mkdir(real(path), { recursive: true });
      if (isOld) {
        const old = new Date(Date.now() - 3_600_000);
        const tree = real('<project>/node_modules');
        for (const path of ['', ...(await readdir(tree, { recursive: true }))])
          await utimes(join(tree, path), old, old);
      }
      const given = Object.entries(env).map(([name, value]) => [name, real(value)]);
      asked.set(run, []);
      const [failed, output] = await new Promise<[boolean, string]>((resolve) => {
        execFile(
          process.execPath,
          [join(scratch, 'package/bin/npm-cli.js'), ...args.map(real)],
          {
            cwd: join(root, 'project', cwd),
            timeout: 60_000,
            env: {
              ...{ PATH: process.env.PATH, HOME: join(root, 'home'), PREFIX: join(root, 'usr') },
              NODE_OPTIONS: `--require=${preload}`,
              npm_config_user_agent: run,
              npm_config_cache: join(root, 'cache'),
              npm_config_logs_max: '0',
              npm_config_update_notifier: 'false',
              npm_config_audit: 'false',
              npm_config_fund: 'false',
              npm_config_fetch_retries: '0',
              ...Object.fromEntries(given),
            },
          },
          (error, stdout, stderr) => resolve([error !== null, `${stdout}${stderr}`]),
        );
      });
      const said = output
        .replaceAll(`${root}/project`, '<project>')
        .replaceAll(`${root}/home`, '<home>')
        .replaceAll(`${root}/usr`, '<usr>');
      const after = await readFile(join(root, 'project/package-lock.json'), 'utf8').catch(
        () => null,
      );
      const left =
        more &&
        leftOf(
          await readdir(join(root, 'project/node_modules')).catch(() => []),
          await readFile(join(root, 'project/ran')).then(
            () => true,
            () => false,
          ),
        );
      await rm(root, { recursive: true, force: true });
      const error = /^npm error code (\S+)/m.exec(said)?.[1] ?? /^npm error .*/m.exec(said)?.[0];
      return reading(
        asked.get(run)!,
        said,
        failed ? null : after,
        failed ? (error ?? said) : undefined,
        left,
      );
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await rm(scratch, { recursive: true, force: true });
    },
  };
}
