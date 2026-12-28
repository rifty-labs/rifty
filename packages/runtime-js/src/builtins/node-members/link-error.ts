import type { Node, Program, getLineInfo, parse } from 'acorn';

interface Asked {
  /** The importer, as the program wrote it. */
  readonly source: string;
  readonly url: string;
  readonly specifier: string;
  readonly name: string;
  readonly fromCjs: boolean;
  /** Two `export *` give the name. */
  readonly ambiguous: boolean;
  readonly acorn: { readonly parse: typeof parse; readonly getLineInfo: typeof getLineInfo };
}

/** The name in the import or re-export that asks for it, as V8 underlines it. */
function nameNode({ source, specifier, name, acorn }: Asked): Node | undefined {
  let program: Program;
  try {
    program = acorn.parse(source, {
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
export function missingExportError(asked: Asked): SyntaxError {
  const { source, specifier, name, ambiguous } = asked;
  const at = nameNode(asked);
  let [line, text, head] = [0, '', ''];
  if (at) {
    const start = asked.acorn.getLineInfo(source, at.start);
    const from = at.start - start.column;
    text = /^[^\r\n\u2028\u2029]*/.exec(source.slice(from))?.[0] ?? '';
    line = start.line;
    const caret = ' '.repeat(start.column) + '^'.repeat(at.end - at.start);
    head = `${asked.url}:${line}\n${text}\n${caret}\n`;
  }
  let message = ambiguous
    ? `The requested module '${specifier}' contains conflicting star exports for name '${name}'`
    : `The requested module '${specifier}' does not provide an export named '${name}'`;
  if (!ambiguous && asked.fromCjs) {
    // Node reads the names off that one line too.
    const names = /{.*}/.exec(text)?.[0].replace(/\s+as\s+/g, ': ');
    message = `Named export '${name}' not found. The requested module '${specifier}' is a CommonJS module, which may not support all module.exports as named exports.\nCommonJS modules can always be imported via the default export, for example using:\n\nimport pkg from '${specifier}';\n${names ? `const ${names} = pkg;\n` : ''}`;
  }
  const error = new SyntaxError(message);
  error.stack = head + error.stack;
  return error;
}
