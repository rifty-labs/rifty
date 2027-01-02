// From the root of a checkout: pnpm exec tsx <this> repo | github [pages]. Lock files that have a registry package with an
// install script which rifty neither substitutes, nor patches, nor refuses as native, nor takes for another `os`.
// `github` reads the first answers of GitHub's code search (`gh api`), not a random sample: another day, others.
import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';

/** `name@version,...`: in how many lock files one of them is optional. */
const { AMONG = '' } = process.env;

interface Entry {
  readonly name?: string;
  readonly version?: string;
  readonly link?: boolean;
  readonly optional?: boolean;
  readonly hasInstallScript?: boolean;
  readonly os?: string[];
  readonly cpu?: string[];
}
const R = process.cwd();
const [mode, pages = '2'] = process.argv.slice(2);
const { nativeSupported } = await import(`${R}/packages/npm-client/src/native-gate.ts`);
const { isPatched } = await import(`${R}/packages/npm-client/src/shadow-shims.ts`);
const { builtinRecipeForTier } = await import(
  `${R}/tools/shadow-registry/src/internal/recipe-selection.ts`
);
const call = promisify(execFile);
const github = async (...args: string[]) =>
  JSON.parse((await call('gh', ['api', ...args], { maxBuffer: 1 << 28 })).stdout);
const isForLinux = (os: readonly string[] = []) =>
  os.length === 0 ||
  (os.some((name) => name.startsWith('!')) ? !os.includes('!linux') : os.includes('linux'));
const found = {
  optional: new Map<string, Set<string>>(),
  required: new Map<string, Set<string>>(),
};
let locks = 0;

function count(id: string, text: string): void {
  const packages: Record<string, Entry> | undefined = JSON.parse(text).packages;
  if (!packages) return;
  locks++;
  for (const [path, entry] of Object.entries(packages)) {
    if (!entry.hasInstallScript || entry.link || !path.includes('node_modules/')) continue;
    const name = entry.name ?? path.slice(path.lastIndexOf('node_modules/') + 13);
    const version = entry.version ?? '';
    if (!isForLinux(entry.os) || !nativeSupported(entry)) continue;
    if (builtinRecipeForTier(name, 'coi') || isPatched(name, version)) continue;
    const group = entry.optional ? found.optional : found.required;
    group.set(`${name}@${version}`, (group.get(`${name}@${version}`) ?? new Set()).add(id));
  }
}

if (mode === 'repo') {
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  for (const file of files.split('\0'))
    if (/(^|\/)package-lock\.json$/.test(file)) count(file, readFileSync(file, 'utf8'));
} else {
  const query = 'q="lockfileVersion" "node_modules/express" filename:package-lock.json';
  const blobs = new Map<string, string>();
  for (let page = 1; page <= Number(pages); page++) {
    const { items } = await github(
      ...['-X', 'GET', 'search/code', '-f', query, '-f', 'per_page=100', '-f', `page=${page}`],
    );
    for (const { sha, repository } of items) blobs.set(sha, repository.full_name);
    await new Promise((resolve) => setTimeout(resolve, 7000));
  }
  const queue = [...blobs];
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [sha, repository] = next;
      const blob = await github(`repos/${repository}/git/blobs/${sha}`).catch(() => undefined);
      try {
        if (blob) count(sha, Buffer.from(blob.content, 'base64').toString('utf8'));
      } catch {
        // Not JSON: not counted.
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, work));
}
for (const [kind, group] of Object.entries(found)) {
  const all = new Set([...group.values()].flatMap((ids) => [...ids]));
  console.log(`${kind}: ${all.size} of ${locks} lock files`);
  const among = AMONG.split(',').flatMap((id) => [...(group.get(id) ?? [])]);
  if (kind === 'optional' && AMONG) console.log(`  with one of AMONG: ${new Set(among).size}`);
  if (kind === 'optional')
    for (const [id, ids] of [...group].sort()) console.log(`  ${id}: ${ids.size}`);
}
