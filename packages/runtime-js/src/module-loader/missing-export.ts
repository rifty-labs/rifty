/** The error of an import that names no export: V8's words and Node's place above them. */
import { type AnyNode, type Program, getLineInfo, parse } from 'acorn';
import { markFatalDecorated } from '../builtins/fatal-report.ts';
import { setFatalSource } from '../builtins/fatal-source.ts';
import { getSourceMapsSupport } from '../source-maps/index.ts';
import type { EsmJob } from './esm-job-types.ts';
import type { Request } from './linked-exports.ts';
import { moduleUrl } from './module-url.ts';
import { isTypeScriptFile } from './resolved-module-read.ts';

const textOf = (name: AnyNode): unknown =>
  name.type === 'Identifier' ? name.name : name.type === 'Literal' ? name.value : undefined;

/** What V8 underlines: the name an import asks for, the whole of an export's `a as b`. */
function askedAt(program: Program, { specifier, ...names }: Request): AnyNode | undefined {
  for (const node of program.body) {
    if (node.type === 'ImportDeclaration' && node.source.value === specifier) {
      const found = node.specifiers.find(
        ({ local }) => 'local' in names && local.name === names.local,
      );
      if (found) return found.type === 'ImportSpecifier' ? found.imported : found;
    }
    if (node.type === 'ExportNamedDeclaration' && node.source?.value === specifier) {
      const found = node.specifiers.find(
        ({ exported }) => 'exported' in names && textOf(exported) === names.exported,
      );
      if (found) return found;
    }
  }
  return undefined;
}

/** `<url>:<line>`, that line and the underline. */
function placeAbove(job: EsmJob, request: Request): readonly string[] {
  const source = job.prepared?.source ?? '';
  const program = parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    allowHashBang: true,
  });
  const asked = askedAt(program, request);
  if (!asked) return [];
  const { line, column } = getLineInfo(source, asked.start);
  const text = source.slice(asked.start - column).split(/[\r\n\u2028\u2029]/u, 1)[0] as string;
  const place = [`${moduleUrl(job.resolved)}:${line}`, text];
  // None under what ends on a later line.
  if (asked.end - asked.start + column > text.length) return place;
  return [
    ...place,
    text.slice(0, column).replace(/[^\t]/g, ' ') + '^'.repeat(asked.end - asked.start),
  ];
}

/** `importer` asked for it; `root`'s link failed over it. */
export function missingExport(
  root: EsmJob,
  importer: EsmJob,
  request: Request,
  conflicting: boolean,
): SyntaxError {
  const { specifier, imported } = request;
  const place = placeAbove(importer, request);
  let message = conflicting
    ? `The requested module '${specifier}' contains conflicting star exports for name '${imported}'`
    : `The requested module '${specifier}' does not provide an export named '${imported}'`;
  // Node tells a CommonJS file by the requests of the module it links, whoever asked; not one of TypeScript,
  // nor under source maps.
  const asked = root.prepared?.dependencies.find((each) => each.specifier === specifier)?.resolved;
  if (
    root.mode === 'async' &&
    !conflicting &&
    asked?.kind === 'cjs' &&
    !isTypeScriptFile(asked.id) &&
    !getSourceMapsSupport().enabled
  ) {
    const names = /{.*}/.exec(place[1] ?? '')?.[0].replace(/\s+as\s+/g, ': ');
    message = `Named export '${imported}' not found. The requested module '${specifier}' is a CommonJS module, which may not support all module.exports as named exports.
CommonJS modules can always be imported via the default export, for example using:

import pkg from '${specifier}';
${names ? `const ${names} = pkg;\n` : ''}`;
  }
  const error = new SyntaxError(message);
  const head = place.map((line) => `${line}\n`).join('');
  if (root.mode === 'async') {
    // Node's `decorateErrorStack`; `require()` leaves the `stack` alone.
    error.stack = head + error.stack;
    markFatalDecorated(error);
  } else setFatalSource(error, head);
  return error;
}
