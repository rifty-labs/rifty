/**
 * The frontend-build scenario's project: the vendored Vite 7 npm tree
 * (`tests/integration/fixtures/registry/vite-trees/vite7-npm`) and TypeScript sources. Shared by
 * the snapshot baker, Node's recorded build and the spec.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const tree = new URL('../../integration/fixtures/registry/vite-trees/', import.meta.url);
export const manifestText = readFileSync(new URL('vite7-npm/package.json', tree), 'utf8');
export const lockText = readFileSync(new URL('vite7-npm/package-lock.json', tree), 'utf8');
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
