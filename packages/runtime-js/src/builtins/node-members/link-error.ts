import type { Node, Program, getLineInfo, parse } from 'acorn';

interface Asked {
  /** The importer, as the program wrote it. */
  readonly source: string;
  readonly url: string;
  readonly specifier: string;
  /** The name asked for. */
  readonly imported: string;
  /** What the importer calls it: an import's name of its own, or the re-export's. */
  readonly local?: string;
  readonly exported?: string;
  /** Two `export *` give the name. */
  readonly ambiguous: boolean;
  /** `import()` or the entry, not `require()`. */
  readonly byImport: boolean;
  /** With Node's advice for CommonJS. */
  readonly advised: boolean;
  readonly acorn: { readonly parse: typeof parse; readonly getLineInfo: typeof getLineInfo };
}

/** The import or re-export that asks, as V8 underlines it. */
function askingNode({ source, local, exported, acorn }: Asked): Node | undefined {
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
  for (const node of program.body) {
    if (node.type === 'ImportDeclaration') {
      for (const each of node.specifiers)
        if (each.local.name === local)
          return each.type === 'ImportSpecifier' ? each.imported : each;
    } else if (node.type === 'ExportNamedDeclaration' && node.source) {
      for (const { start, end, exported: own } of node.specifiers)
        if ((own.type === 'Literal' ? own.value : own.name) === exported)
          return { type: '', start, end };
    }
  }
  return undefined;
}

/** Node's `GetErrorSource`: the place, the line, and what it underlines, 1020 characters at most. */
function placeOf(asked: Asked): string {
  const { source, url, acorn } = asked;
  const at = askingNode(asked);
  if (!at) return '';
  const { line, column } = acorn.getLineInfo(source, at.start);
  const text = /^[^\r\n\u2028\u2029]*/.exec(source.slice(at.start - column))?.[0] ?? '';
  const end = column + at.end - at.start;
  const under =
    end > text.length
      ? ''
      : `${(text.slice(0, column).replace(/[^\t]/g, ' ') + '^'.repeat(end - column)).slice(0, 1020)}\n`;
  return `${url}:${line}\n${text}\n${under}`;
}

interface Missing {
  readonly error: SyntaxError;
  /** Its place in the source. */
  readonly place: string;
  /** Under `import()`: takes the stack, callers of `above` alone, and writes the place into it. */
  readonly finish?: (above: (error: unknown) => void) => void;
}

/** V8's link error as Node gives it (`ModuleJob`, `ModuleJobSync`). */
export function missingExportError(asked: Asked): Missing {
  const { specifier, imported: name } = asked;
  const place = placeOf(asked);
  const error = new SyntaxError(
    `The requested module '${specifier}' ${
      asked.ambiguous
        ? `contains conflicting star exports for name '${name}'`
        : `does not provide an export named '${name}'`
    }`,
  );
  if (!asked.byImport) {
    Error.captureStackTrace(error, missingExportError);
    return { error, place };
  }
  const finish = (above: (error: unknown) => void): void => {
    Error.captureStackTrace(error, above);
    error.stack = place + String(error.stack);
    if (!asked.advised || asked.ambiguous) return;
    // As Node does it: over the lines of the `stack`, the names off the second.
    const lines = error.stack.split('\n');
    const names = /{.*}/.exec(lines[1] ?? '')?.[0].replace(/\s+as\s+/g, ': ');
    error.message = `Named export '${name}' not found. The requested module '${specifier}' is a CommonJS module, which may not support all module.exports as named exports.\nCommonJS modules can always be imported via the default export, for example using:\n\nimport pkg from '${specifier}';\n${names ? `const ${names} = pkg;\n` : ''}`;
    lines[3] = `SyntaxError: ${error.message}`;
    error.stack = lines.join('\n');
  };
  return { error, place, finish };
}
