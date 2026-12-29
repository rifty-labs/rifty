import { buildSync } from 'esbuild';
import ts from 'typescript';

/** `<file>: <name>` for each value a published entry's `.d.ts` declares and its JS does not export. */
export function declaredValuesMissing(entries) {
  const program = ts.createProgram(
    entries.map(({ types }) => types),
    {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noEmit: true,
    },
  );
  const checker = program.getTypeChecker();
  return entries.flatMap(({ types, js }) => {
    const module = checker.getSymbolAtLocation(program.getSourceFile(types));
    if (module === undefined) return [`${types}: no such module`];
    const { metafile } = buildSync({
      entryPoints: [js],
      outdir: '/out',
      format: 'esm',
      metafile: true,
      write: false,
      logLevel: 'error',
    });
    const exported = new Set(Object.values(metafile.outputs)[0].exports);
    return checker
      .getExportsOfModule(module)
      .filter((symbol) => {
        const target =
          symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        return (
          target.flags & ts.SymbolFlags.Value &&
          !symbol.declarations?.some(ts.isTypeOnlyExportDeclaration) &&
          !exported.has(symbol.name)
        );
      })
      .map(({ name }) => `${types}: ${name}`);
  });
}

function difference(left, right) {
  return [...left].filter((entry) => !right.has(entry)).sort();
}

export function assertExactFirstPartyImports(expected, actual) {
  const missing = difference(expected, actual);
  const unexpected = difference(actual, expected);
  if (missing.length === 0 && unexpected.length === 0) return;
  throw new Error(
    [
      missing.length === 0 ? null : `missing external imports: ${missing.join(', ')}`,
      unexpected.length === 0 ? null : `undeclared external imports: ${unexpected.join(', ')}`,
    ]
      .filter(Boolean)
      .join('; '),
  );
}
