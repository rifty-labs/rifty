import type { ParityCase } from './types.ts';

/**
 * A program that blocks on its children (`spawnSync`, `execSync`): it runs as a `node` child, in
 * rifty a kernel Worker, whose ring the harness realm answers.
 */
export function syncChildCase(
  program: string,
  testCase: Omit<ParityCase, 'code' | 'kind'> & { readonly expectedPhysicalWorkers: number },
): ParityCase {
  return {
    ...testCase,
    setup: { ...testCase.setup, files: { ...testCase.setup?.files, 'main.cjs': program } },
    code: "require('node:child_process').spawn('node', ['main.cjs'], { stdio: 'inherit' });",
    kind: 'child-worker',
  };
}
