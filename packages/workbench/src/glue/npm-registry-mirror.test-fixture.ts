/** An embedder's mirror (Verdaccio, Artifactory, Nexus) behind its `/npm-registry/` proxy, as
 * `apps/embed-example/vite.config.ts` forwards it. The mirror names archives by its own address. By
 * default it lets no page read it (no CORS): what a browser makes a failed fetch is one here too. */
import { createHash } from 'node:crypto';
import { type IncomingMessage, type Server, createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { registerBuiltins } from '@riftydev/io';
import { type PackageRegistry, install } from '@riftydev/npm-client';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { MemoryVfs } from '@riftydev/vfs';
import { npmSettings } from './npm-config.ts';
import { installRegistry } from './npm-registries.ts';
import { createProxiedRegistryClient } from './registry-fetch.ts';

// As every worker entry does.
registerBuiltins([baseBuiltins]);

const NAME = 'mirrored';
export const INDEX = "module.exports = 'from the mirror';\n";

/** One file of a tar archive. */
function tar(path: string, text: string): Buffer {
  const body = Buffer.from(text);
  const header = Buffer.alloc(512);
  const field = (value: string, at: number, size: number) => header.write(value, at, size, 'ascii');
  field(path, 0, 100);
  field('0000644\0', 100, 8);
  field('0000000\0', 108, 8);
  field('0000000\0', 116, 8);
  field(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 12);
  field('00000000000\0', 136, 12);
  field('        ', 148, 8);
  field('0', 156, 1);
  field('ustar\0', 257, 6);
  field('00', 263, 2);
  let sum = 0;
  for (const byte of header) sum += byte;
  field(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  const padding = Buffer.alloc((512 - (body.length % 512)) % 512);
  return Buffer.concat([header, body, padding]);
}

const archive = gzipSync(
  Buffer.concat([
    tar('package/package.json', JSON.stringify({ name: NAME, version: '1.0.0' })),
    tar('package/index.js', INDEX),
    Buffer.alloc(1024),
  ]),
);
export const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;

const listen = (server: Server, host: string) =>
  new Promise<string>((done) =>
    server.listen(0, host, () => done(`http://${host}:${(server.address() as AddressInfo).port}`)),
  );

/** How the proxy answers the archive; default: as the mirror does. */
export type ProxyFault = (response: import('node:http').ServerResponse, archive: Buffer) => void;

export interface MirrorStand {
  /** The mirror's own address: `packageAcquisition.registryOrigin`. */
  readonly origin: string;
  /** `packageAcquisition.registryUrl`: the host's proxy. */
  readonly registryUrl: string;
  /** Each request the mirror got: through the proxy or straight from the page; a key it carried. */
  readonly seen: string[];
  /** While set, each archive the proxy serves goes wrong so. */
  fault?: ProxyFault;
  close(): Promise<void>;
}

/** `path`: where the mirror's registry is (Artifactory `/artifactory/api/npm/<repo>`); the proxy
 * forwards `/npm-registry/` there, as `RIFTY_REGISTRY_TARGET=<origin><path>` does. `cors`: a page
 * may read the mirror. */
export async function startMirror(path = '', cors = false): Promise<MirrorStand> {
  const seen: string[] = [];
  const mirror = createServer((asked: IncomingMessage, response) => {
    const isPage = !asked.headers['x-host-proxy'];
    const { authorization } = asked.headers;
    seen.push(
      `${isPage ? 'page' : 'proxy'} ${asked.url}${authorization ? ` ${authorization}` : ''}`,
    );
    if (isPage && !cors) return asked.socket.destroy();
    // As Verdaccio: its address is the one it was asked by.
    const self = `http://${asked.headers.host}${path}`;
    if (asked.url === `${path}/${NAME}`) {
      const dist = { tarball: `${self}/${NAME}/-/${NAME}-1.0.0.tgz`, integrity };
      const version = { name: NAME, version: '1.0.0', dist };
      const packument = {
        name: NAME,
        'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': version },
      };
      return response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify(packument));
    }
    if (asked.url === `${path}/${NAME}/-/${NAME}-1.0.0.tgz`) return response.end(archive);
    response.writeHead(404).end('{}');
  });
  const origin = await listen(mirror, 'localhost');
  const stand: MirrorStand = {
    origin,
    registryUrl: '',
    seen,
    close: async () => {
      await new Promise((closed) => proxy.close(closed));
      await new Promise((closed) => mirror.close(closed));
    },
  };
  const target = new URL(origin);
  const proxy = createServer((asked, response) => {
    if (stand.fault && asked.url!.endsWith('.tgz')) return stand.fault(response, archive);
    const forwarded = request(
      {
        host: target.hostname,
        port: target.port,
        method: asked.method,
        path: path + asked.url!.replace(/^\/npm-registry/, ''),
        // `changeOrigin`: the mirror is asked by its own name.
        headers: { ...asked.headers, host: target.host, 'x-host-proxy': '1' },
      },
      (answer) => {
        response.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(response);
      },
    );
    asked.pipe(forwarded);
  });
  Object.assign(stand, { registryUrl: `${await listen(proxy, '127.0.0.1')}/npm-registry/` });
  return stand;
}

export interface MirrorProject {
  readonly vfs?: MemoryVfs;
  readonly section?: 'dependencies' | 'optionalDependencies';
  readonly npmrc?: string;
  readonly onWarning?: (line: string) => void;
}

/** The registry an install of `/app` asks, as the Workbench terminal has it. */
export async function mirrorRegistry(
  registryUrl: string,
  { vfs = new MemoryVfs(), npmrc = '' }: MirrorProject = {},
): Promise<PackageRegistry> {
  await vfs.mkdir('/app');
  await vfs.writeFile('/app/.npmrc', npmrc);
  const config = await npmSettings(vfs, { cwd: '/app', args: ['install'] });
  const connected = createProxiedRegistryClient({ proxyPrefix: registryUrl });
  return (await installRegistry(vfs, { cwd: '/app', config }, connected)).registry;
}

/** `npm install` of a project that needs the mirror's package, as the Workbench terminal runs it. */
export async function installFromMirror(
  registryUrl: string,
  project: MirrorProject = {},
): Promise<string> {
  const { vfs = new MemoryVfs(), section = 'dependencies', onWarning } = project;
  const registry = await mirrorRegistry(registryUrl, { ...project, vfs });
  const manifest = { name: 'app', version: '1.0.0', [section]: { [NAME]: '1.0.0' } };
  await vfs.writeFile('/app/package.json', JSON.stringify(manifest));
  await install({
    ...{ vfs, cwd: '/app', registry, ignoreScripts: true },
    ...(onWarning && { onWarning }),
  });
  return await vfs.readFileText(`/app/node_modules/${NAME}/index.js`);
}
