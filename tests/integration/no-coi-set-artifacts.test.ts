import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import {
  CAPABILITIES,
  type Capability,
} from '../no-coi/fixtures/frontend-build-set-capabilities.ts';

/**
 * Goal I2's artifacts clause (epic no-coi-composable-sandbox): the frontend-build set's worker graph,
 * built from sources as a host's bundler would (esbuild, `splitting` for the Worker's `import()`s),
 * holds no source of a capability its entry does not compose, in any emitted file, fetched or not.
 * By source path, the set spec's table. Not vacuous: each composed capability holds a source.
 * The set spec's rows read requests (what the owner fetched); this reads what the bundler emits.
 * `stillEmitted`: uncomposed capabilities an entry still emits, pinned as the spec's `STILL_FETCHED`:
 * the PR that takes one out deletes it there; its row reds until then, and again if it comes back.
 */
const SETS = [
  { name: 'the set', entry: 'no-coi-frontend-build-worker.ts', composed: ['zlib'] },
  { name: 'the set without zlib', entry: 'no-coi-frontend-build-no-zlib-worker.ts', composed: [] },
  {
    name: 'the set with the project command',
    entry: 'no-coi-frontend-build-command-worker.ts',
    composed: ['zlib', 'shell'],
    // The project command's own static graph: npm-client's root (`glue/npm-scripts.ts` →
    // `npm-package-json.ts`), `glue/npm-shell-command.ts` (`no-coi-command-installs.ts`), net's
    // registry route (`glue/npm-route.ts` → `npm-config.ts` → `connected-registry.ts`) and https
    // (shell's `git` command → `@riftydev/git`).
    stillEmitted: ['net', 'npm installer'],
  },
] satisfies { name: string; entry: string; composed: Capability[]; stillEmitted?: Capability[] }[];

/** Source path → bytes it has in the emitted files, every emitted file. */
async function emittedSources(entry: string) {
  const { metafile } = await build({
    entryPoints: [resolve('tests/no-coi/fixtures', entry)],
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    outdir: '/tmp/rifty-no-coi-set-artifacts',
    write: false,
    metafile: true,
    logLevel: 'silent',
  });
  const held = new Map<string, number>();
  for (const output of Object.values(metafile.outputs))
    for (const [path, { bytesInOutput }] of Object.entries(output.inputs))
      if (bytesInOutput > 0) held.set(path, (held.get(path) ?? 0) + bytesInOutput);
  return held;
}

it("every pattern of the set's table names a source file", () => {
  // A pattern naming none cannot red: a move would hide its capability.
  const sources = execFileSync('git', ['ls-files', 'packages'], { encoding: 'utf8' })
    .split('\n')
    .filter((path) => /^packages\/[^/]+\/src\//.test(path) && !/\.test\.ts$|fixture/.test(path));
  for (const [capability, patterns] of Object.entries(CAPABILITIES))
    expect(
      patterns.filter((pattern) => !sources.some((path) => pattern.test(path))),
      `${capability}: patterns naming no source file`,
    ).toEqual([]);
});

describe.each(SETS)('$name', (set) => {
  it('emits no source of a capability it does not compose; each one it composes, some', async () => {
    const held = await emittedSources(set.entry);
    const composed: readonly Capability[] = set.composed;
    const still: readonly Capability[] = 'stillEmitted' in set ? set.stillEmitted : [];
    const of = (capability: Capability) =>
      [...held]
        .filter(([path]) => CAPABILITIES[capability].some((pattern) => pattern.test(path)))
        .map(([path, bytes]) => `${path} ${bytes}`);
    const uncomposed = (Object.keys(CAPABILITIES) as Capability[]).filter(
      (capability) => !composed.includes(capability),
    );
    expect(
      Object.fromEntries(
        uncomposed
          .filter((capability) => !still.includes(capability))
          .map((capability) => [capability, of(capability)] as const)
          .filter(([, files]) => files.length > 0),
      ),
      'emitted sources of capabilities the entry does not compose',
    ).toEqual({});
    for (const capability of still)
      expect(
        of(capability).length,
        `${capability} left the artifacts: delete it from stillEmitted`,
      ).toBeGreaterThan(0);
    for (const capability of composed)
      expect(
        of(capability).length,
        `${capability} is composed, yet no emitted file holds it`,
      ).toBeGreaterThan(0);
  }, 120_000);
});
