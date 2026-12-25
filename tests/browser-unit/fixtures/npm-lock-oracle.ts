import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cli, withRegistry } from './npm-express/oracle.ts';

export interface NpmOracle {
  /** What it writes to `packages` of package-lock.json. */
  readonly packages: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** The packuments it reads for that, on an empty cache. */
  readonly packuments: ReadonlySet<string>;
}

/** npm 11.21.3 itself on a project with these dependencies and no lock. */
export async function npmOracle(
  dependencies: Readonly<Record<string, string>>,
  packument: (name: string) => Promise<unknown>,
): Promise<NpmOracle> {
  const packuments = new Set<string>();
  let lock = '';
  await withRegistry(
    async (request, response) => {
      const name = decodeURIComponent(request.url!.slice(1));
      packuments.add(name);
      const found = await packument(name).catch((error) => ({ error: String(error) }));
      response.end(JSON.stringify(found));
    },
    async (dir, _origin, node) => {
      const project = join(dir, 'app');
      writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'app', dependencies }));
      await node([cli, 'install', '--package-lock-only', '--no-audit', '--no-fund']);
      lock = readFileSync(join(project, 'package-lock.json'), 'utf8');
    },
  );
  return { packages: JSON.parse(lock).packages, packuments };
}
