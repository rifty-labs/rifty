import { NODE_EVAL_IMPORT } from '../internal/node-process-globals.ts';
import { rewriteCjsSource } from './cjs.ts';
import { ModuleLoadError } from './errors.ts';
import { rewriteScript } from './script-rewrite.ts';

/** A `-e`/`-p`/stdin script's text for indirect eval: `import()` routed when `imports`, else as written. */
export function rewriteNodeEvalScript(
  source: string,
  filename: string,
  imports: boolean,
): ReturnType<typeof rewriteCjsSource> {
  try {
    return imports ? rewriteCjsSource(source, filename, NODE_EVAL_IMPORT) : rewriteScript(source);
  } catch (error) {
    // No script: V8 words it.
    if (!(error instanceof ModuleLoadError)) throw error;
    return { source, shifts: [] };
  }
}
