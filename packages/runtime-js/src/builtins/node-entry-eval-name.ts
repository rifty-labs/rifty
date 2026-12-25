import { NotImplementedError } from '@riftydev/io';
import { parsesAsJavaScriptScript } from '../module-loader/node-eval-error.ts';
import { detectJavaScriptKind } from '../module-loader/resolver-profile.ts';

/** Node's name of a `new Worker(source, { eval: true })` entry. */
export const WORKER_EVAL = '[worker eval]';

export const isModuleSource = (source: string): boolean =>
  !parsesAsJavaScriptScript(source) && detectJavaScriptKind(undefined, source, true) === 'esm';

/** Node runs module syntax in the source as an ES module. */
export const evalModuleGap = (): NotImplementedError =>
  // TODO(backlog: runtime-js/worker-eval-data-url-entry)
  new NotImplementedError(
    'worker_threads.Worker.eval.module',
    'ES module syntax in an eval Worker is not implemented; use require() or a file',
  );
