/** Without `home` a `~/` in `[include]` stops every command: who calls `makeGit` for a guest has one. */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
/** Each file with its calls, as what it passes HOME by. A new one: pass it, then add it here. */
const CALLERS: Record<string, RegExp[]> = {
  'packages/shell/src/commands/_git-commit-index.ts': [/\bhome: ctx\.env\.HOME\b/],
  // `options` has `home`: git-config-include.integration.test.ts.
  'packages/shell/src/commands/git.ts': [/^options$/, /\.\.\.options\b/],
  'packages/workbench/src/glue/project-git.ts': [/\bhome:/],
};

it('every caller of makeGit in the sources passes HOME', () => {
  const found: Record<string, string[]> = {};
  for (const group of ['packages', 'apps', 'services'])
    for (const owner of readdirSync(join(ROOT, group))) {
      const src = `${group}/${owner}/src`;
      let names: string[] = [];
      try {
        names = readdirSync(join(ROOT, src), { recursive: true }) as string[];
      } catch {}
      for (const name of names) {
        if (!/\.tsx?$/.test(name) || /\.test\.ts$/.test(name)) continue;
        const text = readFileSync(join(ROOT, src, name), 'utf8');
        const calls = [
          ...text.matchAll(/(?<!function )\bmakeGit\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g),
        ];
        if (calls.length) found[`${src}/${name}`] = calls.map(([, args = '']) => args);
      }
    }
  const expected = Object.entries(CALLERS).map(([file, by]) => [
    file,
    by.map((way) => expect.stringMatching(way)),
  ]);
  expect(found).toEqual(Object.fromEntries(expected));
});
