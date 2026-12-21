/** `RuntimeFs` options compile for a host under `exactOptionalPropertyTypes` (`signal: undefined` allowed). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('a host under exactOptionalPropertyTypes passes an optional signal to every method', () => {
  const fixture = fileURLToPath(new URL('./fixtures/exact-optional-fs-host.ts', import.meta.url));
  const base = JSON.parse(
    readFileSync(
      join(fileURLToPath(new URL('../../..', import.meta.url)), 'tsconfig.base.json'),
      'utf8',
    ),
  ) as { compilerOptions: Record<string, unknown> };
  const { options } = ts.convertCompilerOptionsFromJson(
    {
      ...base.compilerOptions,
      noEmit: true,
      declaration: false,
      declarationMap: false,
      exactOptionalPropertyTypes: true,
    },
    '.',
  );
  const program = ts.createProgram([fixture], options);
  const source = program.getSourceFile(fixture);
  const diagnostics = ts
    .getPreEmitDiagnostics(program, source)
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
  expect(diagnostics).toEqual([]);
});
