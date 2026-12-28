import { type Node, type Program, getLineInfo, parse } from 'acorn';
import { markFatalDecorated } from '../builtins/fatal-report.ts';
import type { PreparedDependency, PreparedEsm } from './esm-job-types.ts';
import { moduleUrl } from './module-url.ts';

/** The name in the import or re-export that asks for it, as V8 underlines it. */
function nameNode(source: string, specifier: string, name: string): Node | undefined {
  let program: Program;
  try {
    program = parse(source, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      allowHashBang: true,
    });
  } catch {
    return undefined;
  }
  const named = (node: { type: string; name?: string; value?: unknown }) =>
    (node.type === 'Literal' ? node.value : node.name) === name;
  for (const node of program.body) {
    if (node.type !== 'ImportDeclaration' && node.type !== 'ExportNamedDeclaration') continue;
    if (node.source?.value !== specifier) continue;
    for (const each of node.specifiers) {
      if (each.type === 'ImportDefaultSpecifier' && name === 'default') return each;
      if (each.type === 'ImportSpecifier' && named(each.imported)) return each.imported;
      if (each.type === 'ExportSpecifier' && named(each.local)) return each;
    }
  }
  return undefined;
}

/** Node's `ModuleJob` over V8's link error: its words, and the place before them in `stack`. */
export function missingExportError(
  importer: PreparedEsm,
  { specifier, resolved }: Pick<PreparedDependency, 'specifier' | 'resolved'>,
  name: string,
  ambiguous: boolean,
): SyntaxError {
  const { source } = importer;
  const at = nameNode(source, specifier, name);
  let [line, text, head] = [0, '', ''];
  if (at) {
    const start = getLineInfo(source, at.start);
    const from = at.start - start.column;
    text = /^[^\r\n\u2028\u2029]*/.exec(source.slice(from))?.[0] ?? '';
    line = start.line;
    const caret = ' '.repeat(start.column) + '^'.repeat(at.end - at.start);
    head = `${moduleUrl(importer.resolved)}:${line}\n${text}\n${caret}\n`;
  }
  let message = ambiguous
    ? `The requested module '${specifier}' contains conflicting star exports for name '${name}'`
    : `The requested module '${specifier}' does not provide an export named '${name}'`;
  if (!ambiguous && resolved.kind === 'cjs') {
    // Node reads the names off that one line too.
    const names = /{.*}/.exec(text)?.[0].replace(/\s+as\s+/g, ': ');
    message = `Named export '${name}' not found. The requested module '${specifier}' is a CommonJS module, which may not support all module.exports as named exports.\nCommonJS modules can always be imported via the default export, for example using:\n\nimport pkg from '${specifier}';\n${names ? `const ${names} = pkg;\n` : ''}`;
  }
  const error = new SyntaxError(message);
  if (head) {
    error.stack = head + error.stack;
    markFatalDecorated(error);
  }
  return error;
}
