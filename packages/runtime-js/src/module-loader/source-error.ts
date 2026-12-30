/** What a file that does not compile throws: V8's `SyntaxError`, its words and Node's place of it. */
import { NotImplementedError } from '@riftydev/io';
import { markFatalDecorated } from '../builtins/fatal-report.ts';
import { setFatalSource } from '../builtins/fatal-source.ts';
import { nodeOptionsFile } from '../internal/node-options/index.ts';
import type { SourceSyntax } from '../internal/node-options/source-syntax.ts';
import { ModuleLoadError } from './errors.ts';

/** rifty's own parser refused the text. */
const isParsers = (error: unknown): error is ModuleLoadError =>
  error instanceof ModuleLoadError && error.code === 'SYNTAX_ERROR';

/** V8 takes the file as it is: rifty's parser, or rifty's text of it, is at fault. */
export const syntaxGap = (file: string, error: Error): NotImplementedError =>
  new NotImplementedError('module-loader.syntax', `${file}: ${error.message}`);

/** `null`: the syntax file did not come (offline), or the text is too deep for it. */
function ask<T>(question: (syntax: SourceSyntax) => T): T | null {
  try {
    return question(nodeOptionsFile().sourceSyntax);
  } catch {
    return null;
  }
}

/** Then still a `SyntaxError` that names the file and, where the parser told it, the line; its own words. */
function plain(file: string, error: Error, inStack: boolean): Error {
  const { message } = error;
  // `Failed to parse … <file>: <words> (<line>:<column>)`
  const head = isParsers(error) ? `${error.specifier}: ` : '';
  const own = message.slice(Math.max(0, message.indexOf(head)) + head.length);
  const [position, line] = (isParsers(error) && / \((\d+):\d+\)$/u.exec(own)) || [''];
  const words = own.slice(0, own.length - position.length);
  // Too deep a text is no wrong one.
  if (words.includes('call stack')) return syntaxGap(file, error);
  const thrown = new SyntaxError(words);
  const place = `${file}${line === undefined ? '' : `:${line}`}\n`;
  if (inStack) {
    // A program's own `prepareStackTrace` may have made it no text.
    if (typeof thrown.stack === 'string') thrown.stack = `${place}\n${thrown.stack}`;
    markFatalDecorated(thrown);
  } else setFatalSource(thrown, place);
  return thrown;
}

/** `error`: what stopped the compilation of `code`. */
export function cjsSyntaxError(error: unknown, code: string, filename: string): unknown {
  if (!isParsers(error) && !(error instanceof SyntaxError)) return error;
  const refused = ask((syntax) => syntax.commonJsError(code, filename));
  if (refused === null) return plain(filename, error, true);
  if (refused === undefined) return syntaxGap(filename, error);
  // Node's `stack` has the place, the report prints it from there.
  markFatalDecorated(refused);
  return refused;
}

/** `error`: rifty's parser's. A module's `stack` has no place: Node's report alone tells it. */
export function esmSyntaxError(error: unknown, code: string, url: string): unknown {
  if (!isParsers(error)) return error;
  const refused = ask((syntax) => syntax.moduleError(code, url));
  if (refused === null) return plain(url, error, false);
  if (refused === undefined) return syntaxGap(url, error);
  const [words, place] = refused;
  const thrown = new SyntaxError(words);
  setFatalSource(thrown, place);
  return thrown;
}
