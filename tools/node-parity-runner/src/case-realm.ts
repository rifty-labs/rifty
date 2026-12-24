import type { ParityCase } from './types.ts';

/** The case leaves its realm changed for the next one: it runs in a disposable Worker. */
export function changesItsRealm(testCase: ParityCase): boolean {
  return Boolean(testCase.patchesSharedRealm || testCase.composedWithoutNet || testCase.nodeFetch);
}

/** rifty's `fetch` globals, as a Workbench process has them. */
export async function installCaseFetch(): Promise<void> {
  const { installNodeFetch } = await import(
    '../../../packages/runtime-js/src/builtins/fetch/install.ts'
  );
  installNodeFetch();
}
