import { joinPath } from '@riftydev/vfs/internal';
import { getProcessCwd } from '../builtins/process.ts';
import { fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import type { ResolvedModule } from './resolver.ts';

/** The ES module of `node --input-type=module -e`; whether it is the process's main is the caller's (`NodeEvalProgram.main`). */
export function nodeEvalModule(source: string): ResolvedModule {
  const cwd = getProcessCwd();
  return {
    id: joinPath(cwd, '[eval1]'),
    // Node resolves the name against the directory's URL: its brackets stay.
    url: `${fileURLFromResolvedPath(joinPath(cwd, '-')).href.slice(0, -1)}[eval1]`,
    kind: 'esm',
    source: source.replace(/^#!.*/, ''),
    packageRoot: null,
  };
}
