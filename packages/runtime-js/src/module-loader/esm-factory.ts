import { publishRuntimeGlobal } from '../internal/worker-globals.ts';
import { ModuleLoadError } from './errors.ts';
import type { EsmDirectFactory, EsmFactory, PreparedEsm } from './esm-job-types.ts';

export function compileEsmFactory(
  resolved: { readonly id: string },
  transformed: PreparedEsm['transformed'],
  asyncBody: boolean,
  globalKeyCheck: string,
  functionHelper: string,
  globals: string[],
): EsmFactory {
  const helper = transformed.helpers;
  try {
    return new Function(
      helper.dynamicImport,
      helper.importStatic,
      helper.slots,
      '__resolveStatic',
      helper.rebuildExports,
      helper.importMetaUrl,
      helper.metaDirname,
      helper.metaFilename,
      helper.metaMain,
      helper.assetPath,
      helper.metaResolve,
      functionHelper,
      'Function',
      globalKeyCheck,
      helper.topLevelAwait,
      ...globals,
      `const ${helper.runtimeObject} = Object; return (${asyncBody ? 'async ' : ''}function* () {\nconst ${helper.importMeta} = { dirname: ${helper.metaDirname}, filename: ${helper.metaFilename}, main: ${helper.metaMain}, resolve: ${helper.metaResolve}, url: ${helper.importMetaUrl} }; ${transformed.instantiationBody} yield;\n${transformed.body}\n})();\n//# sourceURL=${resolved.id}`,
    ) as EsmFactory;
  } catch (error) {
    const message = (error as Error).message ?? String(error);
    publishRuntimeGlobal('esmLastBody', transformed.body);
    publishRuntimeGlobal('esmLastFile', resolved.id);
    const stack = (error as Error).stack ?? '';
    const match = /<anonymous>:(\d+):(\d+)/.exec(stack);
    const around = match
      ? snippetForBody(transformed.body, Number(match[1]), Number(match[2]))
      : `\n(no offset in stack; body length=${transformed.body.length}, stashed at globalThis.__rifty.esmLastBody)`;
    throw new ModuleLoadError(
      'SYNTAX_ERROR',
      resolved.id,
      `Failed to wrap transformed ESM body for ${resolved.id}: ${message}${around}`,
      resolved.id,
    );
  }
}

export function compileDirectEsmFactory(
  resolved: { readonly id: string },
  transformed: PreparedEsm['transformed'],
  globalKeyCheck: string,
  functionHelper: string,
  globals: string[],
): EsmDirectFactory {
  const helper = transformed.helpers;
  try {
    return new Function(
      helper.dynamicImport,
      helper.importStatic,
      helper.slots,
      '__resolveStatic',
      helper.rebuildExports,
      helper.importMetaUrl,
      helper.metaDirname,
      helper.metaFilename,
      helper.metaMain,
      helper.assetPath,
      helper.metaResolve,
      functionHelper,
      'Function',
      globalKeyCheck,
      helper.topLevelAwait,
      ...globals,
      `const ${helper.runtimeObject} = Object; return (async function () {
const ${helper.importMeta} = { dirname: ${helper.metaDirname}, filename: ${helper.metaFilename}, main: ${helper.metaMain}, resolve: ${helper.metaResolve}, url: ${helper.importMetaUrl} }; ${transformed.instantiationBody}
${transformed.body}
})();
//# sourceURL=${resolved.id}`,
    ) as EsmDirectFactory;
  } catch (error) {
    const message = (error as Error).message ?? String(error);
    throw new ModuleLoadError(
      'SYNTAX_ERROR',
      resolved.id,
      `Failed to wrap transformed ESM body for ${resolved.id}: ${message}`,
      resolved.id,
    );
  }
}

function snippetForBody(body: string, line: number, _col: number): string {
  const bodyLine = line - 2;
  const lines = body.split('\n');
  const start = Math.max(0, bodyLine - 4);
  const end = Math.min(lines.length, bodyLine + 4);
  const numbered = lines
    .slice(start, end)
    .map((text, index) => {
      const lineNumber = start + index;
      const marker = lineNumber === bodyLine - 1 ? '>> ' : '   ';
      const display = text.length > 200 ? `${text.slice(0, 200)}…` : text;
      return `${marker}${String(lineNumber + 1).padStart(5, ' ')} | ${display}`;
    })
    .join('\n');
  return `\nNear body line ${bodyLine}:\n${numbered}`;
}
