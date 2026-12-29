/** What a file that does not compile throws: V8's `SyntaxError`, its words and Node's place of it. */
import { NotImplementedError } from '@riftydev/io';
import { markFatalDecorated } from '../builtins/fatal-report.ts';
import { setFatalSource } from '../builtins/fatal-source.ts';
import { sourceSyntax } from '../builtins/vm/scope-engine-file.ts';
import type { SourceSyntax } from '../builtins/vm/source-syntax.ts';
import { ModuleLoadError } from './errors.ts';

/** rifty's own parser refused the text. */
const isParsers = (error: unknown): error is ModuleLoadError =>
  error instanceof ModuleLoadError && error.code === 'SYNTAX_ERROR';

/** V8 takes the file as it is: rifty's parser, or rifty's text of it, is at fault. */
export const syntaxGap = (file: string, error: Error): NotImplementedError =>
  new NotImplementedError('module-loader.syntax', `${file}: ${error.message}`);

/** The syntax file did not come (offline): still a `SyntaxError` that names the file, in the parser's words. */
function unread(file: string, { message }: Error): SyntaxError {
  const [, words = message, line] = /([^:]*?)(?: \((\d+):\d+\))?$/u.exec(message) ?? [];
  const thrown = new SyntaxError(words.trim());
  setFatalSource(thrown, `${file}${line === undefined ? '' : `:${line}`}\n`);
  return thrown;
}

function open(): SourceSyntax | undefined {
  try {
    return sourceSyntax();
  } catch {
    return undefined;
  }
}

/** `error`: what stopped the compilation of `code`. */
export function cjsSyntaxError(error: unknown, code: string, filename: string): unknown {
  if (!isParsers(error) && !(error instanceof SyntaxError)) return error;
  const syntax = open();
  if (syntax === undefined) return unread(filename, error);
  const refused = syntax.commonJsError(code, filename);
  if (refused === undefined) return syntaxGap(filename, error);
  // Node's `stack` has the place, the report prints it from there.
  markFatalDecorated(refused);
  return refused;
}

/** `error`: rifty's parser's. A module's `stack` has no place: Node's report alone tells it. */
export function esmSyntaxError(error: unknown, code: string, url: string): unknown {
  if (!isParsers(error)) return error;
  const syntax = open();
  if (syntax === undefined) return unread(url, error);
  const refused = syntax.moduleError(code, url);
  if (refused === undefined) return syntaxGap(url, error);
  const [words, place] = refused;
  const thrown = new SyntaxError(words);
  setFatalSource(thrown, place);
  return thrown;
}
