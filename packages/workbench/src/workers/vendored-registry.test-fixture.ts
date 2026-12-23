import { readFileSync } from 'node:fs';
import {
  type Packument,
  RegistryClient,
  type VersionManifest,
  compare,
} from '@riftydev/npm-client';

const root = new URL('../../../../tests/integration/fixtures/registry/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', root), 'utf8')) as {
  entries: { name: string; version: string; manifest: string; tarball: string }[];
};

/** Only network is replaced; metadata and archives are genuine vendored packages.
 *  `requests` (optional) records every fetched URL; `offline` answers 503 while it returns true;
 *  `rest` serves the names and archives this registry lacks. */
export function vendoredRegistry(
  requests?: string[],
  offline: () => boolean = () => false,
  rest?: (url: string) => Promise<Response>,
): RegistryClient {
  const packs = new Map<string, Packument>();
  const archives = new Map<string, string>();
  for (const entry of manifest.entries) {
    const version = JSON.parse(
      readFileSync(new URL(entry.manifest, root), 'utf8'),
    ) as VersionManifest;
    const pack = packs.get(entry.name) ?? { name: entry.name, 'dist-tags': {}, versions: {} };
    pack.versions[entry.version] = version;
    const latest = pack['dist-tags']?.latest;
    if (!latest || compare(entry.version, latest) > 0)
      pack['dist-tags'] = { latest: entry.version };
    packs.set(entry.name, pack);
    archives.set(version.dist.tarball, entry.tarball);
  }
  return new RegistryClient({
    baseUrl: 'packument:',
    maxRetries: 0,
    fetch: async (url) => {
      requests?.push(url);
      if (offline()) return new Response('down', { status: 503 });
      const archive = archives.get(url);
      if (archive) return new Response(new Uint8Array(readFileSync(new URL(archive, root))));
      const pack = packs.get(url.replace(/^packument:\/+/, ''));
      if (pack) return Response.json(pack);
      return rest?.(url) ?? new Response('missing vendored package', { status: 404 });
    },
  });
}
