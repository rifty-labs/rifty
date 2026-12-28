/**
 * The frontend-build projects. The set spec's: the vendored Vite 7 npm tree
 * (`tests/integration/fixtures/registry/vite-trees/vite7-npm`) and TypeScript sources. The goal's
 * scenario (packed spec): the bench's project, `tools/perf/no-coi-build/project`, its registry
 * `tests/integration/fixtures/registry/no-coi-build`. Shared by the snapshot baker, Node's recorded
 * builds and the specs.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** A lock and the dir whose `provenance.json` vendors its archives. */
export interface VendoredProject {
  readonly registry: URL;
  readonly manifestText: string;
  readonly lockText: string;
}

export const tree = new URL('../../integration/fixtures/registry/vite-trees/', import.meta.url);
export const manifestText = readFileSync(new URL('vite7-npm/package.json', tree), 'utf8');
export const lockText = readFileSync(new URL('vite7-npm/package-lock.json', tree), 'utf8');

export const benchDir = fileURLToPath(
  new URL('../../../tools/perf/no-coi-build/project/', import.meta.url),
);
/** The bench's project: every file, path → base64, as the bench writes it. */
export const benchFiles: Readonly<Record<string, string>> = Object.fromEntries(
  readdirSync(benchDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.parentPath.includes('node_modules'))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => [relative(benchDir, path).replaceAll('\\', '/'), readFileSync(path, 'base64')]),
);
const benchText = (path: string) => Buffer.from(benchFiles[path] ?? '', 'base64').toString('utf8');

export const projects = {
  'vite7-npm': { registry: tree, manifestText, lockText },
  'no-coi-build': {
    registry: new URL('../../integration/fixtures/registry/no-coi-build/', import.meta.url),
    manifestText: benchText('package.json'),
    lockText: benchText('package-lock.json'),
  },
} satisfies Record<string, VendoredProject>;

/** What Node's recorded build of the bench's project is pinned to: each file's SHA-256 (`lock`, `manifest`: npm's two). */
export function benchInputs(): Record<string, string> {
  const names: Record<string, string> = { 'package-lock.json': 'lock', 'package.json': 'manifest' };
  return Object.fromEntries(
    Object.entries(benchFiles).map(([path, base64]) => [
      names[path] ?? path,
      createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex'),
    ]),
  );
}
export const sources: Readonly<Record<string, string>> = {
  'index.html':
    '<!doctype html><html><head><title>App</title></head><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>\n',
  'src/style.css': '.greeting { color: #ff0000; padding: 8px; }\n',
  'src/greet.ts':
    'export interface Greeting { readonly text: string }\nexport const greet = (name: string): Greeting => ({ text: `hello ${name}` });\n',
  'src/main.ts':
    'import "./style.css";\nimport { greet } from "./greet";\nconst app = document.getElementById("app")!;\napp.className = "greeting";\napp.textContent = greet("vite " + (20 + 22)).text;\n',
};
/** The project's config in the zlib-less set's scenario: Vite never calls `zlib.gzip` with it. */
export const noCompressedSizeConfig: Readonly<Record<string, string>> = {
  'vite.config.mjs': 'export default { build: { reportCompressedSize: false } };\n',
};
/** A failed build's stderr up to its stack, whose frames name the machine; the duration masked. */
export function stderrHead(stderr: string): string[] {
  const lines = stderr.split('\n');
  const stack = lines.findIndex((line) => /^\s+at /u.test(line));
  return lines
    .slice(0, stack < 0 ? lines.length : stack)
    .map((line) => line.replace(/ in (?:\d+ms|[\d.]+s)$/u, ' in <time>'));
}

/** What Node's recorded build is pinned to. */
export function inputs(): Record<string, string> {
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  return Object.fromEntries(
    Object.entries({
      manifest: manifestText,
      lock: lockText,
      ...sources,
      ...noCompressedSizeConfig,
    }).map(([path, text]) => [path, sha(text)]),
  );
}
