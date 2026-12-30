import type { Node, Program, getLineInfo, parse } from 'acorn';
import type { EsmJob } from '../../module-loader/esm-job-types.ts';
import type { ResolvedModule } from '../../module-loader/resolved-module-read.ts';

/** An import or a re-export: the name asked for, and what the importer calls it. */
export interface Asked {
  readonly specifier: string;
  readonly imported: string;
  readonly local?: string;
  readonly exported?: string;
}

/** What the linker lends: this file is read at the first error (ADR-0640). */
interface Linker {
  readonly childOf: (job: EsmJob, specifier: string) => EsmJob | undefined;
  /** Two `export *` give the name. */
  readonly isAmbiguous: (job: EsmJob, asked: Asked) => boolean;
  readonly moduleUrl: (resolved: ResolvedModule) => string;
  readonly magicComment: (
    source: string,
    name: 'sourceURL',
    sourceType: 'module',
  ) => string | undefined;
  readonly getSourceMapsSupport: () => { readonly enabled: boolean };
  readonly isTypeScriptFile: (path: string) => boolean;
  readonly parse: typeof parse;
  readonly getLineInfo: typeof getLineInfo;
}

/** The import or re-export that asks, as V8 underlines it. */
function askingNode(source: string, { local, exported }: Asked, linker: Linker): Node | undefined {
  let program: Program;
  try {
    program = linker.parse(source, {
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
function placeOf(source: string, url: string, asked: Asked, linker: Linker): string {
  const at = askingNode(source, asked, linker);
  if (!at) return '';
  const { line, column } = linker.getLineInfo(source, at.start);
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

/** Where V8 throws for a missing name: past every module that only hands it on by name. */
function originOf(from: EsmJob, first: Asked, { childOf }: Linker): [EsmJob, Asked] {
  const seen = new Set<Asked>();
  let job = from;
  let asked = first;
  while (!seen.has(asked)) {
    seen.add(asked);
    const { imported } = asked;
    const child = childOf(job, asked.specifier);
    const linked = child?.prepared?.transformed.linkedExports;
    if (!child || !linked) return [job, asked];
    const own = linked.localExports.find((each) => each.exported === imported)?.local;
    const next =
      own === undefined
        ? linked.namedReexports.find((each) => each.exported === imported)
        : linked.importBindings.find((each) => each.local === own);
    if (!next) return [job, asked];
    job = child;
    asked = next;
  }
  return [from, first];
}

/** Node's `ModuleWrap.isCommonJS`: not a TypeScript file. */
function isCommonJs(root: EsmJob, specifier: string, { isTypeScriptFile }: Linker): boolean {
  const resolved = root.prepared?.dependencies.find(
    (each) => each.specifier === specifier,
  )?.resolved;
  if (resolved?.kind !== 'cjs' || resolved.written !== undefined) return false;
  return resolved.hooked !== undefined || !isTypeScriptFile(resolved.id);
}

/** V8's link error as Node gives it (`ModuleJob`, `ModuleJobSync`): `job` asks `first`, under `root`. */
export function missingExportError(
  job: EsmJob,
  first: Asked,
  root: EsmJob,
  linker: Linker,
): Missing {
  const [origin, asked] = originOf(job, first, linker);
  const { specifier, imported: name } = asked;
  const { source = '', resolved = origin.resolved } = origin.prepared ?? {};
  const url = linker.magicComment(source, 'sourceURL', 'module') ?? linker.moduleUrl(resolved);
  const ambiguous = linker.isAmbiguous(origin, asked);
  const place = placeOf(source, url, asked, linker);
  const error = new SyntaxError(
    `The requested module '${specifier}' ${
      ambiguous
        ? `contains conflicting star exports for name '${name}'`
        : `does not provide an export named '${name}'`
    }`,
  );
  // `require()` has no advice and the place only in the report.
  if (root.mode !== 'async') {
    Error.captureStackTrace(error, missingExportError);
    return { error, place };
  }
  const advised =
    !ambiguous && !linker.getSourceMapsSupport().enabled && isCommonJs(root, specifier, linker);
  let done = false;
  const finish = (above: (error: unknown) => void): void => {
    if (done) return;
    done = true;
    Error.captureStackTrace(error, above);
    error.stack = place + String(error.stack);
    if (!advised) return;
    // As Node does it: over the lines of the `stack`, the names off the second.
    const lines = error.stack.split('\n');
    const names = /{.*}/.exec(lines[1] ?? '')?.[0].replace(/\s+as\s+/g, ': ');
    error.message = `Named export '${name}' not found. The requested module '${specifier}' is a CommonJS module, which may not support all module.exports as named exports.\nCommonJS modules can always be imported via the default export, for example using:\n\nimport pkg from '${specifier}';\n${names ? `const ${names} = pkg;\n` : ''}`;
    lines[3] = `SyntaxError: ${error.message}`;
    error.stack = lines.join('\n');
  };
  return { error, place, finish };
}
